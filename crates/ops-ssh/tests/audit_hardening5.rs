//! Synthetic generations only. Exercise the public reader without recording events.
use ops_ssh::{
    audit::{Snapshot, LIMIT},
    Store,
};
use serde_json::{json, Value};
use std::{fs, path::Path};

fn read(current: impl AsRef<[u8]>, old: impl AsRef<[u8]>) -> Snapshot {
    let root = env!("CARGO_TARGET_TMPDIR");
    fs::create_dir_all(root).unwrap();
    let dir = tempfile::tempdir_in(root).unwrap();
    let files = [
        (dir.path().join("audit.jsonl"), current.as_ref()),
        (dir.path().join("audit.jsonl.1"), old.as_ref()),
    ];
    for (path, data) in &files {
        fs::write(path, data).unwrap();
    }
    let snapshot = Store(dir.path().to_owned()).audit().read().unwrap();
    assert_eq!(Path::new(&snapshot.path), files[0].0);
    assert_eq!(snapshot.size_bytes, current.as_ref().len() as u64);
    for (path, data) in files {
        assert!(fs::read(path).unwrap() == data);
    }
    snapshot
}

fn row(summary: &str) -> Value {
    json!({
        "timestamp": 0, "source": "desktop", "processId": 0, "success": true,
        "category": "terminal", "action": "connect", "summary": summary,
    })
}

const REQUIRED: [&str; 4] = ["source", "category", "action", "summary"];
const OPTIONAL: [&str; 4] = ["serverId", "serverName", "fileName", "snippetName"];
const SENTINEL: &str = "synthetic-audit-tail";

#[test]
fn shorthand_and_reserved_ignorables_cannot_supply_or_separate_content() {
    let controls = ('\u{1bca0}'..='\u{1bca3}')
        .chain(['\u{2065}', '\u{e0000}'])
        .chain('\u{fff0}'..='\u{fff8}')
        .chain('\u{e0002}'..='\u{e001f}')
        .chain('\u{e0080}'..='\u{e00ff}')
        .chain('\u{e01f0}'..='\u{e0fff}');
    let mut bad = Vec::new();
    let mut kept = Vec::new();
    for (index, c) in controls.enumerate() {
        let mut required = row("坏行");
        required[REQUIRED[index % 4]] = json!(format!("前{c}后"));
        bad.push(required.to_string());
        let mut optional = row("保留");
        optional["serverId"] = json!(format!("左{c}右"));
        optional["serverName"] = json!(format!("　{c}\u{200d}"));
        kept.push(optional.to_string());
    }
    assert_eq!(kept.len(), 3773);
    let snapshot = read(bad.join("\n"), kept.join("\n"));
    assert_eq!(snapshot.events.len(), kept.len());
    assert!(snapshot.events.iter().all(|e| e.summary == "保留"
        && e.server_id.is_none() && e.server_name.is_none()));
}

#[test]
fn escaped_controls_after_the_cut_and_inside_short_labels_are_checked() {
    let mut template = row(&format!("{}CUT", "文".repeat(342)));
    let mut optional = row(r"原样 \u2065 \ud82f\udca0");
    for key in OPTIONAL {
        optional[key] = json!("首CUT尾");
    }
    let mut rows = Vec::new();
    for escape in [r"\u2065", r"\ufff8", r"\ud82f\udca0", r"\udb40\udcff", r"\udb43\udfff"] {
        rows.push(template.to_string().replace("CUT", escape));
        rows.push(optional.to_string().replace("CUT", escape));
    }
    template["summary"] = json!("邻\u{1bc9f}\u{1bca4}\u{fffc}\u{e0100}\u{e01ef}\u{e1000}");
    let snapshot = read(rows.join("\r\n"), template.to_string());
    assert_eq!(snapshot.events.len(), 6);
    for event in &snapshot.events[..5] {
        assert_eq!(event.summary, optional["summary"]);
        assert!(event.server_id.is_none() && event.server_name.is_none());
        assert!(event.file_name.is_none() && event.snippet_name.is_none());
    }
    assert_eq!(snapshot.events[5].summary, template["summary"]);
}

#[test]
fn quoted_and_spaced_markers_are_checked_without_rewriting_ordinary_text() {
    let markers = [
        "PaSs\u{200c}Word \u{a0}=", r#"{"passphrase" : "#, "'ToKeN'　:",
        "api_key\u{2009}=", "API-Key ：", "apiKey=", "SECRET＝",
        "Authorization　:", "Bearer\u{a0}", "PRIVATE　 KEY ", "SHA256 :",
    ];
    let mut rows = Vec::new();
    for marker in markers {
        let text = [marker, SENTINEL].concat();
        for key in REQUIRED {
            let mut bad = row("坏行");
            bad[key] = json!(text);
            rows.push(bad.to_string());
        }
        let mut kept = row("保留");
        for key in OPTIONAL {
            kept[key] = json!(text);
        }
        rows.push(kept.to_string());
    }
    let ordinary = "token 使用说明　API-Key 标签 'secret' 文件版本 = 2";
    let snapshot = read(rows.join("\n"), row(ordinary).to_string());
    assert!(!serde_json::to_string(&snapshot).unwrap().contains(SENTINEL));
    assert_eq!(snapshot.events.len(), markers.len() + 1);
    assert_eq!(snapshot.events.last().unwrap().summary, ordinary);
    assert!(snapshot.events[..markers.len()].iter().all(|e| e.summary == "保留"
        && e.server_id.is_none() && e.server_name.is_none()
        && e.snippet_name.is_none() && e.file_name.is_none()));
}

#[test]
fn password_in_uri_authority_is_not_returned_in_source_or_summary() {
    let mut rows = Vec::new();
    for user in ["demo", ""] {
        let uri = ["sample", "://", user, ":", SENTINEL, "@example.invalid:9/path"].concat();
        let mut bad = row("来源");
        bad["source"] = json!(uri);
        rows.push(bad.to_string());
        rows.push(row(&format!("连接 {uri}")).to_string());
        rows.push(row(&format!("{}{uri}", "x".repeat(1024))).to_string());
    }
    let ordinary = "sample://demo@example.invalid:9/path:name@tag";
    let snapshot = read(rows.join("\n"), row(ordinary).to_string());
    assert!(!serde_json::to_string(&snapshot).unwrap().contains(SENTINEL));
    assert_eq!(snapshot.events.len(), 1);
    assert_eq!(snapshot.events[0].summary, ordinary);
}

#[test]
fn markers_after_legacy_batch_limits_do_not_leak_or_erase_sibling_fields() {
    let prefix = "x".repeat(64 * 1024);
    let mut import = row(&prefix);
    import["category"] = json!("config");
    import["action"] = json!("importSshConfig");
    let mut batch = row("名单");
    batch["action"] = json!("broadcast");
    batch["serverId"] = json!(format!("{prefix}y"));
    let mut rows = vec![import.to_string()];
    for marker in ["To\u{1bca2}ken=", "api_key\u{fff0}:", "\"password\" : "] {
        let text = [prefix.as_str(), marker, SENTINEL].concat();
        import["summary"] = json!(text);
        batch["serverName"] = json!(text);
        rows.extend([import.to_string(), batch.to_string()]);
    }
    let snapshot = read("", rows.join("\n"));
    assert!(!serde_json::to_string(&snapshot).unwrap().contains(SENTINEL));
    assert_eq!(snapshot.events.len(), 4);
    for event in &snapshot.events[..3] {
        assert_eq!(event.summary, "名单");
        assert_eq!(event.server_id.as_deref(), batch["serverId"].as_str());
        assert!(event.server_name.is_none());
    }
    assert_eq!(snapshot.events[3].summary, prefix);
}

#[test]
fn escaped_selector_neighbors_count_decoded_bytes_in_all_text_budgets() {
    // Each escaped pair costs 12 bytes on disk and four after decoding.
    for (selector, escape) in [('\u{e0100}', r"\udb40\udd00"), ('\u{e01ef}', r"\udb40\uddef")] {
        let short = format!("{}文{selector}", "x".repeat(121));
        let long = format!("{}文{selector}", "y".repeat(1017));
        assert_eq!((short.len(), long.len()), (128, 1024));
        let mut exact = row(&long);
        for key in ["category", "source", "action", "serverId", "serverName", "snippetName"] {
            exact[key] = json!(short);
        }
        exact["fileName"] = json!(long);
        let mut rows = vec![exact.to_string()];
        for key in ["category", "source", "action"] {
            let mut bad = exact.clone();
            bad[key] = json!(format!("{short}!"));
            rows.push(bad.to_string());
        }
        let mut over = exact.clone();
        for key in OPTIONAL.into_iter().chain(["summary"]) {
            over[key] = json!(format!("{}!", exact[key].as_str().unwrap()));
        }
        rows.push(over.to_string());
        let snapshot = read(rows.join("\n").replace(selector, escape), "");
        assert_eq!(snapshot.events.len(), 2);
        let over = &snapshot.events[0];
        assert_eq!(over.summary, format!("{}文…", "y".repeat(1017)));
        assert!(over.file_name.is_none() && over.snippet_name.is_none());
        assert!(over.server_id.is_none() && over.server_name.is_none());
        assert_eq!(serde_json::to_value(&snapshot.events[1]).unwrap(), exact);
    }
}

#[test]
fn empty_and_null_labels_do_not_rescue_missing_or_mistyped_fields() {
    let mut minimal = row("合法");
    minimal["source"] = json!("");
    let mut rows = vec![minimal.to_string()];
    for key in REQUIRED {
        let mut bad = minimal.clone();
        bad.as_object_mut().unwrap().remove(key);
        rows.push(bad.to_string());
        bad[key] = Value::Null;
        rows.push(bad.to_string());
        if key != "source" {
            bad[key] = json!("");
            rows.push(bad.to_string());
        }
    }
    for value in [Value::Null, json!(""), json!(false), json!(0)] {
        let mut item = minimal.clone();
        for key in OPTIONAL {
            item[key] = value.clone();
        }
        rows.push(item.to_string());
    }
    let snapshot = read("", rows.join("\n"));
    assert_eq!(snapshot.events.len(), 3);
    let first = &snapshot.events[0];
    assert!(first.source.is_empty() && first.server_name.is_none() && first.server_id.is_none());
    assert!(first.file_name.is_none() && first.snippet_name.is_none());
    assert!(snapshot.events.iter().all(|event| event == first));
}

#[test]
fn valid_object_prefix_with_truncated_trailer_is_never_a_second_event() {
    let valid = row("同一条").to_string();
    let trailer = br#" {"serverName":"\udb40\uddef"}"#;
    let mut current = Vec::new();
    for end in 2..=trailer.len() {
        current.extend_from_slice(valid.as_bytes());
        current.extend_from_slice(&trailer[..end]);
        current.push(b'\n');
    }
    for tail in [b"\0".as_slice(), b" \xef\xbb", b"\xf0\x9f\x92", b"null"] {
        current.extend_from_slice(valid.as_bytes());
        current.extend_from_slice(tail);
        current.push(b'\n');
    }
    let snapshot = read(&current, b"");
    assert!(snapshot.events.is_empty());
    current.extend_from_slice(valid.as_bytes());
    let snapshot = read(current, format!("{valid}\r\n{valid}"));
    assert_eq!(snapshot.events.len(), 3);
    assert!(snapshot.events.iter().all(|e| e == &snapshot.events[0]));
}

#[test]
fn escaped_numeric_keys_still_require_unsigned_decimal_integers_without_rounding() {
    let mut full = row("上限");
    full["source"] = json!("mcp");
    full["tool"] = Value::Null;
    let limits = [
        ("timestamp", 8_640_000_000_000_000), ("processId", u64::from(u32::MAX)),
        ("sizeBytes", u64::MAX), ("durationMs", u64::MAX),
    ];
    for (key, max) in limits {
        full[key] = json!(max);
    }
    let mut rows = Vec::new();
    for (key, max) in limits {
        let mut other = full.clone();
        other.as_object_mut().unwrap().remove(key);
        let object = other.to_string();
        let start = object.strip_suffix('}').unwrap();
        let escaped = format!(r"{}\u{:04x}", &key[..key.len() - 1], key.as_bytes().last().unwrap());
        let over = u128::from(max) + 1;
        for number in [format!("-{max}"), format!("+{max}"), over.to_string(),
            format!("{max}e-0"), format!("{max}.000000000000000001"), "−1".into()]
        {
            rows.push(format!(r#"{start},"{escaped}":{number}}}"#));
        }
        // Both values are valid and distinct. Neither occurrence should win.
        rows.push(format!(r#"{start},"{escaped}":0,"{key}":{max}}}"#));
    }
    let snapshot = read(rows.join("\n"), full.to_string());
    assert_eq!(snapshot.events.len(), 1);
    let event = &snapshot.events[0];
    assert_eq!((event.timestamp, event.process_id), (limits[0].1, u32::MAX));
    assert_eq!((event.size_bytes, event.duration_ms), (Some(u64::MAX), Some(u64::MAX)));
    assert!(event.tool.is_none());
}

#[test]
fn window_never_promotes_a_nested_object_to_a_complete_line() {
    let valid = row("嵌套").to_string();
    let tail = row("末条").to_string();
    let mut bytes = format!("{valid}\n").into_bytes();
    bytes.resize(LIMIT as usize - tail.len() - 1, b'x');
    bytes.push(b'\n');
    bytes.extend_from_slice(tail.as_bytes());
    assert_eq!(bytes.len() as u64, LIMIT);
    let exact = read(&bytes, "");
    assert_eq!(exact.events.len(), 2);
    assert_eq!(exact.events[1].summary, "嵌套");
    // A truncated array in the previous generation, an unfinished object in this one.
    bytes.insert(0, b'[');
    assert_eq!(bytes.len() as u64, LIMIT + 1);
    let current = [br#"{"payload":"#.as_slice(), &bytes[1..]].concat();
    let clipped = read(current, &bytes);
    assert_eq!(clipped.events.len(), 2);
    assert!(clipped.events.iter().all(|e| e.summary == "末条"));
}

//! Synthetic JSONL generations only. Exercise the public snapshot reader.
use ops_ssh::{
    audit::{Event, LIMIT},
    Store,
};
use serde_json::{json, Value};
use std::{fs, path::Path};

const SENTINEL: &str = "audit-six-fixture";
const REQUIRED: [&str; 4] = ["source", "category", "action", "summary"];
const LABELS: [&str; 4] = ["serverId", "serverName", "snippetName", "fileName"];

fn read(current: impl AsRef<[u8]>, old: impl AsRef<[u8]>) -> Vec<Event> {
    let root = env!("CARGO_TARGET_TMPDIR");
    fs::create_dir_all(root).unwrap();
    let dir = tempfile::tempdir_in(root).unwrap();
    let files = [
        (dir.path().join("audit.jsonl"), current.as_ref()),
        (dir.path().join("audit.jsonl.1"), old.as_ref()),
    ];
    for (path, bytes) in &files {
        fs::write(path, bytes).unwrap();
    }
    let snapshot = Store(dir.path().to_owned()).audit().read().unwrap();
    assert_eq!(Path::new(&snapshot.path), files[0].0);
    assert_eq!(snapshot.size_bytes, current.as_ref().len() as u64);
    for (path, bytes) in files {
        assert!(fs::read(path).unwrap() == bytes);
    }
    assert!(!serde_json::to_string(&snapshot).unwrap().contains(SENTINEL));
    snapshot.events
}

fn row(summary: &str) -> Value {
    json!({
        "timestamp": 0, "source": "desktop", "processId": 0, "success": true,
        "category": "terminal", "action": "connect", "summary": summary,
    })
}

fn field_cases(text: &str) -> Vec<String> {
    let mut lines = Vec::new();
    for key in REQUIRED {
        let mut bad = row("跳过");
        bad[key] = json!(text);
        lines.push(bad.to_string());
    }
    let mut kept = row("保留");
    for key in LABELS {
        kept[key] = json!(text);
    }
    lines.push(kept.to_string());
    lines
}

fn check_kept(events: &[Event], count: usize) {
    assert_eq!(events.len(), count);
    assert!(events.iter().all(|e| e.summary == "保留"
        && e.server_id.is_none() && e.server_name.is_none()
        && e.snippet_name.is_none() && e.file_name.is_none()));
}

#[test]
fn every_noncharacter_is_rejected_in_plain_and_escaped_text() {
    let mut raw = Vec::new();
    let mut escaped = Vec::new();
    let points = (0xfdd0..=0xfdef).chain(
        (0..=16).flat_map(|plane| [plane * 65536 + 65534, plane * 65536 + 65535]),
    );
    for point in points {
        let c = char::from_u32(point).unwrap();
        let escape: String = c.encode_utf16(&mut [0; 2]).iter()
            .map(|unit| format!(r"\u{unit:04x}")).collect();
        raw.extend(field_cases(&format!("首{c}尾")));
        escaped.extend(field_cases(&c.to_string()).iter().map(|line| line.replace(c, &escape)));
    }
    check_kept(&read(raw.join("\n"), escaped.join("\r\n")), 2 * 66);
}

#[test]
fn escaped_controls_and_noncharacters_are_checked_past_the_visible_prefix() {
    let template = row(&format!("{}TAIL", "x".repeat(1024))).to_string();
    let mut rows = Vec::new();
    for point in (0..=31).chain(127..=159).chain([0xfdd0, 0xffff]) {
        rows.push(template.replace("TAIL", &format!(r"\u{point:04X}")));
    }
    rows.push(template.replace("TAIL", r"\uDBFF\uDFFE"));
    let visible = concat!("\u{fdcf}\u{fdf0}\u{fffd}\u{10fffd}", r"\uFFFF\uDBFF\uDFFE");
    let events = read(rows.join("\n"), row(visible).to_string());
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].summary, visible);
}

#[test]
fn fullwidth_keys_and_typographic_quotes_cannot_expose_values() {
    let markers = [
        "Ｐａｓｓ\u{200d}Ｗｏｒｄ＝", "ｐａｓｓｐｈｒａｓｅ＇:", "“Token”　：",
        "‘Secret’=", "ＡＰＩ＿Ｋｅｙ＂＝", "Ａｐｉ－Ｋｅｙ:", "API　Key :",
        "ＳＨＡ２５６:", "Ｂｅａｒｅｒ　", "Ａuthorization:", "privateKey=", "private-key:",
    ];
    let mut rows = Vec::new();
    for marker in markers {
        rows.extend(field_cases(&[marker, SENTINEL].concat()));
    }
    let ordinary = "“Ｔｏｋｅｎ” 说明　ＡＰＩ－Ｋｅｙ 版本＝２";
    let events = read(rows.join("\n"), row(ordinary).to_string());
    assert_eq!(events.last().unwrap().summary, ordinary);
    check_kept(&events[..events.len() - 1], markers.len());
}

#[test]
fn sensitive_text_straddling_display_and_batch_limits_is_checked_in_full() {
    let marker = ["ＡＰＩ", "＿", "Ｋｅｙ", "＝", SENTINEL].concat();
    let mut lines = Vec::new();
    for limit in [1024, 64 * 1024] {
        for offset in [limit - 1, limit, limit + 1] {
            let text = ["x".repeat(offset), marker.clone()].concat();
            let mut bad = row(&text);
            if limit > 1024 {
                bad["category"] = json!("config");
                bad["action"] = json!("importSshConfig");
            }
            lines.push(bad.to_string());
        }
    }
    let mut batch = row("名单");
    batch["action"] = json!("broadcast");
    batch["serverId"] = json!("保留的 ID");
    for tail in [marker.as_str(), "\u{10ffff}"] {
        batch["serverName"] = json!(format!("{}{tail}", "x".repeat(64 * 1024)));
        lines.push(batch.to_string());
    }
    let events = read("", lines.join("\n"));
    assert_eq!(events.len(), 2);
    assert!(events.iter().all(|e| e.server_name.is_none()
        && e.server_id.as_deref() == Some("保留的 ID")));
}

#[test]
fn width_folding_does_not_change_decoded_byte_budgets() {
    let short = format!("{}Ａ", "x".repeat(125));
    let long = format!("{}Ｂ!", "y".repeat(1020));
    assert_eq!((short.len(), long.len()), (128, 1024));
    let mut exact = row(&long);
    exact["source"] = json!(short);
    exact["serverName"] = json!(short);
    exact["fileName"] = json!(long);
    let mut bad = exact.clone();
    bad["source"] = json!(format!("{short}!"));
    let mut over = exact.clone();
    over["serverName"] = json!(format!("{short}!"));
    over["fileName"] = json!(format!("{long}!"));
    over["summary"] = json!(format!("{long}!"));
    let lines = format!("{exact}\n{bad}\n{over}").replace('Ａ', r"\uff21").replace('Ｂ', r"\uff22");
    let events = read(lines, "");
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].summary, format!("{}…", "y".repeat(1020)));
    assert!(events[0].server_name.is_none() && events[0].file_name.is_none());
    assert_eq!(events[1].source, short);
    assert_eq!(events[1].server_name.as_deref(), Some(short.as_str()));
    assert_eq!(events[1].file_name.as_deref(), Some(long.as_str()));
    assert_eq!(events[1].summary, long);
}

#[test]
fn width_folding_never_grants_mcp_source_tool_or_command_matches() {
    let mut lines = Vec::new();
    for (source, tool, command) in [
        ("ｍｃｐ", "exec_command", "uptime"),
        ("mcp", "ｅxec_command", "uptime"),
        ("mcp", "exec_command", "ｕptime"),
    ] {
        let mut item = row("调用");
        item["source"] = json!(source);
        item["tool"] = json!(tool);
        item["command"] = json!(command);
        item["durationMs"] = json!(1);
        lines.push(item.to_string());
    }
    let events = read(lines.join("\n"), "");
    assert_eq!(events.len(), 3);
    assert!(events.iter().all(|e| e.command.is_none()));
    assert_eq!(events[0].tool.as_deref(), Some("exec_command"));
    assert_eq!(events[1].tool.as_deref(), Some("unknown"));
    assert_eq!(events[2].source, "ｍｃｐ");
    assert_eq!(events[2].source_key(), "desktop");
    assert!(events[2].tool.is_none() && events[2].duration_ms.is_none());
}

#[test]
fn empty_and_absent_metadata_can_coincide_but_duplicate_keys_are_invalid() {
    let mut base = row("同一条");
    base["source"] = json!("mcp");
    let valid = base.to_string();
    let start = valid.strip_suffix('}').unwrap();
    let empty = format!(r#"{start},"serverId":"","command":"","tool":null,"durationMs":null}}"#);
    let mut lines = vec![valid.clone(), empty.clone()];
    for (name, escaped, value) in [
        ("serverId", r"ser\u0076er\u0049d", r#""""#),
        ("command", r"c\u006fmm\u0061nd", r#""""#),
        ("durationMs", r"dur\u0061tion\u004ds", "0"),
    ] {
        for (first, last) in [("null", value), (value, "null")] {
            lines.push(format!(r#"{start},"{name}":{first},"{escaped}":{last}}}"#));
        }
    }
    let events = read(lines.join("\n"), empty);
    assert_eq!(events.len(), 3);
    assert!(events.iter().all(|e| e == &events[0]));
    assert!(events[0].server_id.is_none() && events[0].command.is_none());
    assert!(read("", "").is_empty());
}

#[test]
fn scaled_decimal_limits_and_signed_zero_are_never_coerced_to_integers() {
    let mut exact = row("上限");
    exact["source"] = json!("mcp");
    let limits = [
        ("timestamp", 8_640_000_000_000_000), ("processId", u64::from(u32::MAX)),
        ("sizeBytes", u64::MAX), ("durationMs", u64::MAX),
    ];
    for (key, max) in limits {
        exact[key] = json!(max);
    }
    let mut lines = Vec::new();
    for (key, max) in limits {
        let mut item = exact.clone();
        item[key] = json!("NUMBER");
        let template = item.to_string();
        let over = u128::from(max) + 1;
        for number in [
            over.to_string(), format!("-{over}"), format!("{max}{}e-96", "0".repeat(96)),
            format!("{over}{}e-96", "0".repeat(96)), "-0e+2147483648".into(),
            "0e-2147483649".into(), "1e-".into(),
        ] {
            lines.push(template.replace(r#""NUMBER""#, &number));
        }
    }
    let events = read(lines.join("\n"), exact.to_string());
    assert_eq!(events.len(), 1);
    assert_eq!((events[0].timestamp, events[0].process_id), (limits[0].1, u32::MAX));
    assert_eq!((events[0].size_bytes, events[0].duration_ms), (Some(u64::MAX), Some(u64::MAX)));
}

#[test]
fn clipped_or_malformed_surrogate_pairs_stay_local_to_one_line() {
    let template = row("首PAIR尾").to_string();
    let pair = r"\udbff\udffd";
    let mut lines = Vec::new();
    for end in 1..pair.len() {
        lines.push(template.replace("PAIR", &pair[..end]));
    }
    for malformed in [r"\udffd", r"\udbff\udbff", r"\udffd\udbff", r"\udbff\u0000"] {
        lines.push(template.replace("PAIR", malformed));
    }
    let valid = template.replace("PAIR", pair);
    let events = read(format!("{valid}\n{}\n{valid}", lines.join("\n")), valid);
    assert_eq!(events.len(), 3);
    assert!(events.iter().all(|e| e.summary == "首\u{10fffd}尾"));
}

#[test]
fn a_window_starting_inside_a_utf8_scalar_drops_only_that_line() {
    let tail = row("末条").to_string();
    let head = row("首行🦀").to_string();
    let padding = LIMIT as usize - head.len() - tail.len() - 1;
    let exact = format!("{head}{}\n{tail}", " ".repeat(padding));
    assert_eq!(exact.len() as u64, LIMIT);
    let over = format!(" {exact}");
    assert_eq!(over.len() as u64, LIMIT + 1);
    let events = read(&over, &exact);
    assert_eq!(events.len(), 3);
    assert_eq!(events[0].summary, "末条");
    assert_eq!(events[0], events[1]);
    assert_eq!(events[2].summary, "首行🦀");

    // Shift the window start into each continuation byte of a four-byte scalar.
    for bytes in 1..=3 {
        let offset = head.find('🦀').unwrap() + bytes;
        let clipped = format!("{exact}{}", " ".repeat(offset));
        let events = read(&clipped, "");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].summary, "末条");
    }
}

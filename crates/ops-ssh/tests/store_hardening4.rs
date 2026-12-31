//! Synthetic servers.json snapshots. Only the fixture writer changes files.
use ops_ssh::{Auth, Profile, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::{tempdir, TempDir};

fn fixture() -> (TempDir, Store) {
    let dir = tempdir().unwrap();
    let store = Store(dir.path().into());
    (dir, store)
}

// A valid first row would actually be shared if a reader ignored a bad tail.
fn row(store: &Store, id: &str) -> Value {
    json!({
        "id": id, "name": "fixture-label", "host": "fixture.invalid", "port": 22,
        "username": "demo", "auth": Auth::Key, "keyPath": store.0.join("unused"),
        "fingerprint": format!("SHA256:{}", "A".repeat(43)), "mcp": true
    })
}

fn pair(store: &Store, tail: &Value) -> String {
    json!([row(store, "first"), tail]).to_string()
}

fn load(store: &Store, text: &str) -> Vec<Profile> {
    fs::write(store.file(), text).unwrap();
    let rows = store.list().unwrap();
    assert!(fs::read(store.file()).unwrap() == text.as_bytes());
    rows
}

fn reject(store: &Store, bytes: &[u8]) -> String {
    fs::write(store.file(), bytes).unwrap();
    let error = store.list().err().expect("invalid snapshot accepted");
    assert!(!error.contains("fixture-") && !error.contains("unused"), "{error}");
    assert_eq!(store.get("first").unwrap_err(), error);
    assert_eq!(store.route("first").unwrap_err(), error);
    assert_eq!(store.desktop_profiles().unwrap_err(), error);
    assert_eq!(store.shared_profiles().unwrap_err(), error);
    assert!(fs::read(store.file()).unwrap() == bytes);
    assert_eq!(fs::read_dir(&store.0).unwrap().count(), 1);
    error
}

fn escape(text: &str) -> String {
    text.encode_utf16().map(|unit| format!(r"\u{unit:04x}")).collect()
}

#[test]
fn hidden_format_controls_fail_both_literal_and_escaped_at_the_name_limit() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    tail["username"] = json!("");
    tail["mcp"] = json!(false);
    let controls = ['\u{00ad}', '\u{034f}', '\u{180e}', '\u{e0001}'].into_iter()
        .chain('\u{17b4}'..='\u{17b5}')
        .chain('\u{2061}'..='\u{2064}')
        .chain('\u{206a}'..='\u{206f}')
        .chain('\u{fff9}'..='\u{fffb}')
        .chain('\u{13430}'..='\u{1343f}')
        .chain('\u{1d173}'..='\u{1d17a}')
        .chain('\u{e0020}'..='\u{e007f}');
    for c in controls {
        let name = format!("{}{c}", "x".repeat(128 - c.len_utf8()));
        tail["name"] = json!(name);
        let input = pair(&store, &tail);
        let literal = reject(&store, input.as_bytes());
        assert_eq!(reject(&store, input.replace(c, &escape(&c.to_string())).as_bytes()), literal);
    }
    // Literal backslash text and adjacent code points are not controls.
    let name = "\\u17b4\u{17b3}\u{17b6}\u{1342f}\u{13440}";
    tail["name"] = json!(name);
    assert_eq!(load(&store, &pair(&store, &tail))[1].name, name);
}

#[test]
fn hidden_controls_in_login_path_and_labels_fail_before_normalization() {
    let (_dir, store) = fixture();
    for field in ["username", "keyPath", "group", "tags"] {
        let mut tail = row(&store, "tail");
        tail[field] = match field {
            "keyPath" => json!(store.0.join("unused-MARK")),
            "tags" => json!(["ok", "okMARK "]),
            "group" => json!(" MARK组"),
            _ => json!("demoMARK"),
        };
        let input = pair(&store, &tail).replace("MARK", &escape("\u{13430}"));
        let rows: Vec<Profile> = serde_json::from_str(&input).unwrap();
        assert!(rows[1].validate().is_err(), "{field}");
        reject(&store, input.as_bytes());
    }
}

#[test]
fn modifiers_need_content_but_remain_part_of_visible_names() {
    let (_dir, store) = fixture();
    let mut profile: Profile = serde_json::from_value(row(&store, "tail")).unwrap();
    let modifiers = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{2800}',
                     '\u{200c}', '\u{200d}', '\u{180f}'].into_iter()
        .chain('\u{180b}'..='\u{180d}')
        .chain('\u{fe00}'..='\u{fe0f}')
        .chain('\u{e0100}'..='\u{e01ef}');
    for c in modifiers {
        profile.name = format!(" \u{3000}{c}\u{a0}");
        assert!(profile.validate().is_err(), "U+{:04X}", c as u32);
        profile.name.push('名');
        profile.validate().unwrap();
    }
    let mut tail = row(&store, "tail");
    let name = format!("{}👩\u{200d}💻\u{e01ef}\u{2800}", "x".repeat(110));
    assert_eq!(name.len(), 128);
    tail["name"] = json!(name);
    let text = pair(&store, &tail).replace(&name, &escape(&name));
    assert_eq!(load(&store, &text)[1].name, name);
    tail["name"] = json!(format!("{name}x"));
    assert!(reject(&store, pair(&store, &tail).as_bytes()).contains("128"));
}

#[test]
fn invisible_only_fields_are_not_equivalent_to_absent_optional_text() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    tail["mcp"] = json!(false);
    tail["username"] = json!("");
    tail["group"] = json!(" \u{3000}");
    tail["tags"] = json!(["", " \u{a0}", "组"]);
    let rows = load(&store, &pair(&store, &tail));
    assert!(rows[1].username.is_empty() && rows[1].group.is_empty());
    assert_eq!(rows[1].tags, ["组"]);
    let hidden = "\u{200c}\u{180f}\u{e01ef}\u{3164}\u{2800}";
    for field in ["username", "group", "tags"] {
        let mut invalid = tail.clone();
        invalid[field] = if field == "tags" { json!(["组", hidden]) } else { json!(hidden) };
        reject(&store, pair(&store, &invalid).as_bytes());
    }
}

#[test]
fn final_ids_and_forward_references_must_have_content_even_when_they_match() {
    let (_dir, store) = fixture();
    let mut first = row(&store, "first");
    first["jumpProfileId"] = json!("REF");
    for id in ["\u{115f}\u{200d}\u{fe0f}", "a\u{2063}b", "入口\u{e007f}"] {
        let hop = row(&store, id);
        let err = reject(&store, pair(&store, &hop).as_bytes());
        assert!(err.contains("连接 ID"), "{err}");
        let linked = json!([first, hop]).to_string().replace("REF", &escape(id));
        let err = reject(&store, linked.as_bytes());
        assert!(err.contains("跳板机连接 ID"), "{err}");
    }
}

#[test]
fn a_full_buffer_of_whitespace_is_an_error_but_an_empty_array_clears_sharing() {
    const LIMIT: usize = 2 * 1024 * 1024;
    let (_dir, store) = fixture();
    let valid = json!([row(&store, "first")]).to_string();
    let expected = load(&store, &valid);
    assert_eq!(store.shared_profiles().unwrap(), expected);

    let mut bytes = vec![b' '; LIMIT];
    bytes[..2].copy_from_slice(b"\r\n");
    assert!(reject(&store, &bytes).contains("第 2 行意外结束"));
    bytes[LIMIT - 2..].copy_from_slice(b"[]");
    fs::write(store.file(), &bytes).unwrap();
    assert!(store.shared_profiles().unwrap().is_empty());
    assert!(store.get("first").is_err());
    bytes.push(b'\n');
    assert!(reject(&store, &bytes).contains("2 MiB"));
    assert_eq!(load(&store, &valid), expected);
}

#[test]
fn malformed_utf8_inside_a_tag_fails_even_with_a_complete_json_suffix() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    tail["tags"] = json!(["正常", "前MARK后", "末"]);
    let text = pair(&store, &tail);
    let (left, right) = text.split_once("MARK").unwrap();
    for bad in [
        &b"\xc0\xaf"[..], b"\xed\xa0\x80", b"\xf4\x90\x80\x80", b"\x80",
        b"\xf0", b"\xf0\x9f", b"\xf0\x9f\x8c",
    ] {
        let bytes = [left.as_bytes(), bad, right.as_bytes()].concat();
        assert!(reject(&store, &bytes).contains("格式错误"));
    }
    assert_eq!(load(&store, &text.replace("MARK", "🌐"))[1].tags[1], "前🌐后");
}

#[test]
fn escaped_hostname_labels_and_separators_have_independent_limits() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    tail["host"] = json!("HOST");
    tail["port"] = json!(u16::MAX);
    tail["lastUsedAt"] = json!(8_640_000_000_000_000_u64);
    let text = pair(&store, &tail);
    let host = |middle, end| {
        ["A".repeat(63), "b".repeat(middle), "C".repeat(63), "d".repeat(end)].join(".")
    };
    let full = host(63, 61);
    assert_eq!(full.len(), 253);
    let valid = text.replace("HOST", &escape(&full));
    let expected = load(&store, &valid);
    assert_eq!(expected[1].host, full);
    assert_eq!(store.shared_profiles().unwrap(), expected);
    // Move one byte between labels to overflow only the interior label.
    for (bad, len) in [(host(64, 60), 253), (host(63, 62), 254)] {
        assert_eq!(bad.len(), len);
        assert!(reject(&store, text.replace("HOST", &escape(&bad)).as_bytes()).contains("主机名"));
    }
}

#[test]
fn numeric_tokens_cannot_round_to_a_limit_or_wrap_to_zero() {
    let (_dir, store) = fixture();
    for (field, max) in [("port", "65535"), ("lastUsedAt", "8640000000000000")] {
        let mut tail = row(&store, "tail");
        tail[field] = json!("NUMBER");
        let text = pair(&store, &tail);
        let wire = |token: &str| text.replace(r#""NUMBER""#, token);
        let expected = load(&store, &wire(max));
        for token in [
            &format!("{max}.0000000000000000001"), &format!("-{max}"),
            "-18446744073709551616", "-1e-9999", "18446744073709551617",
            "0.0000000000000000000000000001", "1e4294967296",
        ] {
            let err = reject(&store, wire(token).as_bytes());
            assert!(!err.contains(token));
        }
        assert_eq!(load(&store, &wire(max)), expected);
    }
}

#[test]
fn duplicate_grants_pins_and_numbers_never_override_an_earlier_value() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    tail["lastUsedAt"] = json!(0);
    let text = pair(&store, &tail);
    let prefix = text.strip_suffix("}]").unwrap();
    for extra in [
        r#""m\u0063p":false"#, r#""m\u0063p":true"#,
        r#""finger\u0070rint":null"#, r#""\u0061uth":"key""#,
        r#""p\u006frt":1"#, r#""last\u0055sedAt":8640000000000000"#,
        r#""p\u006frt":65536"#, r#""last\u0055sedAt":-1"#,
    ] {
        let duplicate = format!("{prefix},{extra}}}]");
        assert!(reject(&store, duplicate.as_bytes()).contains("格式错误"));
    }
    for unfinished in [r#""m\u0063p":tr"#, r#""finger\u0070rint":"\ud83e"#, r#""p\u006frt":1e-"#] {
        let truncated = format!("{prefix},\r\n{unfinished}");
        assert!(reject(&store, truncated.as_bytes()).contains("第 2 行意外结束"));
    }
    assert_eq!(load(&store, &text).len(), 2);
}

#[test]
fn distinct_visible_ids_keep_modifiers_and_duplicate_logins_keep_their_own_grants() {
    let (_dir, store) = fixture();
    let id = "入口\u{e01ef}";
    let mut first = row(&store, "first");
    first["jumpProfileId"] = json!("REF");
    let mut other = row(&store, "入口");
    other["mcp"] = json!(false);
    let mut hop = row(&store, id);
    hop["tags"] = json!(["入口", id, "入口", id]);
    let text = json!([first, other, hop]).to_string().replace("REF", &escape(id));
    let rows = load(&store, &text);
    assert_eq!(rows[2].tags, ["入口", id]);
    assert_eq!(store.route("first").unwrap().profiles()[0].id, id);
    assert_eq!(store.shared_profiles().unwrap(), [rows[0].clone(), rows[2].clone()]);
    let duplicate = text.replace(&escape(id), "入口").replace(id, "入口");
    assert!(reject(&store, duplicate.as_bytes()).contains("重复"));
}

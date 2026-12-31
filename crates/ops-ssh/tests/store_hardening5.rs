//! Only the fixture writer touches disk. All Store calls read synthetic snapshots.
use ops_ssh::{Auth, Profile, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::{tempdir, TempDir};

fn fixture() -> (TempDir, Store) {
    let dir = tempdir().unwrap();
    let store = Store(dir.path().into());
    (dir, store)
}

fn row(store: &Store, id: &str) -> Value {
    json!({
        "id": id, "name": "marker-name", "host": "marker.invalid", "port": 22,
        "username": "marker-user", "auth": Auth::Key, "keyPath": store.0.join("marker-unused"),
        "fingerprint": format!("SHA256:{}", "A".repeat(43)), "mcp": true
    })
}

fn pair(store: &Store, tail: &Value) -> String {
    json!([row(store, "first"), tail]).to_string()
}

fn unchanged(store: &Store, input: &[u8]) {
    assert!(fs::read(store.file()).unwrap() == input);
    assert_eq!(fs::read_dir(&store.0).unwrap().count(), 1);
}

fn load(store: &Store, text: &str) -> Vec<Profile> {
    fs::write(store.file(), text).unwrap();
    let rows = store.list().unwrap();
    unchanged(store, text.as_bytes());
    rows
}

fn reject(store: &Store, input: &[u8]) -> String {
    fs::write(store.file(), input).unwrap();
    let error = store.list().err().expect("invalid snapshot accepted");
    assert!(!error.contains("marker"), "diagnostic exposed fixture data");
    assert!(store.get("first").err().as_ref() == Some(&error));
    assert!(store.route("first").err().as_ref() == Some(&error));
    assert!(store.desktop_profiles().err().as_ref() == Some(&error));
    assert!(store.shared_profiles().err().as_ref() == Some(&error));
    unchanged(store, input);
    error
}

fn escaped(text: &str) -> String {
    text.encode_utf16().map(|u| format!(r"\u{u:04x}")).collect()
}

#[test]
fn reserved_default_ignorables_neither_supply_nor_hide_content() {
    let (_dir, store) = fixture();
    let mut profile: Profile = serde_json::from_value(row(&store, "tail")).unwrap();
    for c in ['\u{2065}', '\u{e0000}'].into_iter()
        .chain('\u{fff0}'..='\u{fff8}')
        .chain('\u{e0002}'..='\u{e001f}')
        .chain('\u{e0080}'..='\u{e00ff}')
        .chain('\u{e01f0}'..='\u{e0fff}')
    {
        for name in [c.to_string(), format!("入{c}口")] {
            profile.name = name;
            assert!(profile.validate().is_err(), "U+{:X}", c as u32);
        }
    }
}

#[test]
fn shorthand_and_reserved_controls_fail_at_byte_128_in_both_spellings() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    for c in ('\u{1bca0}'..='\u{1bca3}').chain([
        '\u{2065}', '\u{fff0}', '\u{fff8}', '\u{e0000}', '\u{e0002}', '\u{e001f}',
        '\u{e0080}', '\u{e00ff}', '\u{e01f0}', '\u{e0fff}',
    ]) {
        tail["name"] = json!(format!("{}{c}", "x".repeat(128 - c.len_utf8())));
        let text = pair(&store, &tail);
        let error = reject(&store, text.as_bytes());
        assert_eq!(reject(&store, text.replace(c, &escaped(&c.to_string())).as_bytes()), error);
    }
    let name = "入\u{1bc9f}\u{1bca4}\\u2065口";
    tail["name"] = json!(name);
    assert_eq!(load(&store, &pair(&store, &tail))[1].name, name);
}

#[test]
fn reserved_and_shorthand_controls_cannot_hide_in_login_path_or_empty_labels() {
    let (_dir, store) = fixture();
    let mut base = row(&store, "tail");
    base["mcp"] = json!(false);
    base["username"] = json!("");
    base["group"] = json!("  ");
    base["tags"] = json!(["", "组", " 组 "]);
    assert_eq!(load(&store, &pair(&store, &base))[1].tags, ["组"]);
    for (field, value) in [
        ("group", json!(" \u{3000}MARK ")),
        ("tags", json!(["", "组", " 组MARK "])),
        ("username", json!("userMARK")),
        ("keyPath", json!(store.0.join("unused-MARK"))),
    ] {
        let mut tail = base.clone();
        tail[field] = value;
        let text = pair(&store, &tail);
        for c in ["\u{1bca2}", "\u{2065}", "\u{fff7}", "\u{e0abc}"] {
            reject(&store, text.replace("MARK", &escaped(c)).as_bytes());
        }
    }
}

#[test]
fn matching_hidden_ids_and_forward_links_still_fail_before_resolution() {
    let (_dir, store) = fixture();
    let mut first = row(&store, "first");
    first["jumpProfileId"] = json!("REF");
    for c in ['\u{1bca0}', '\u{2065}', '\u{fff0}', '\u{e00ff}', '\u{e01f0}'] {
        let id = format!("{}{c}", "x".repeat(128 - c.len_utf8()));
        let hop = row(&store, &id);
        assert!(reject(&store, pair(&store, &hop).as_bytes()).contains("连接 ID"));
        let linked = json!([first, hop]).to_string().replace("REF", &escaped(&id));
        assert!(reject(&store, linked.as_bytes()).contains("跳板机连接 ID"));
    }
}

#[test]
fn selectors_between_reserved_ranges_keep_distinct_routes_at_the_id_limit() {
    let (_dir, store) = fixture();
    let mut first = row(&store, "first");
    first["jumpProfileId"] = json!("REF");
    let prefix = "x".repeat(124);
    let a = format!("{prefix}\u{e0100}");
    let b = format!("{prefix}\u{e01ef}");
    let text = json!([first, row(&store, &a), row(&store, &b)]).to_string();
    let valid = text.replace("REF", &escaped(&b));
    let rows = load(&store, &valid);
    assert_eq!(store.route("first").unwrap().profiles()[0], rows[2]);
    assert_eq!(store.shared_profiles().unwrap(), rows);
    let duplicate = valid.replace(&a, &escaped(&b));
    assert!(reject(&store, duplicate.as_bytes()).contains("重复"));
    let over = text.replace("REF", &format!("{}x", escaped(&b)));
    assert!(reject(&store, over.as_bytes()).contains("跳板机连接 ID"));
}

#[test]
fn missing_hop_reports_only_the_record_number_even_for_a_private_name() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "marker-id");
    tail["name"] = json!(["ssh", "://", "demo", ":", "marker-", "fake", "@host.invalid"].concat());
    tail["jumpProfileId"] = json!("marker-absent");
    let text = pair(&store, &tail);
    let error = reject(&store, text.as_bytes());
    assert!(error.contains("第 2 条连接") && error.contains("跳板机不存在"));
    let repaired = text.replace("marker-absent", "first");
    assert_eq!(load(&store, &repaired).len(), 2);
    assert_eq!(store.route("marker-id").unwrap().profiles()[0].id, "first");
}

#[test]
fn empty_or_malformed_keys_cannot_hide_extra_fields_or_mask_truncation() {
    let (_dir, store) = fixture();
    let text = pair(&store, &row(&store, "tail"));
    let prefix = text.strip_suffix("}]").unwrap();
    for key in ["", r"\u0000", r"gr\u2065oup", r"gr\ud800oup", r"\udc00", r"marker-\uZZZZ"] {
        let input = format!("{prefix},\r\n\"{key}\":\"marker-value\"}}]");
        assert!(reject(&store, input.as_bytes()).contains("格式错误"));
    }
    for suffix in [r"gr\u", r"gr\u00", r"marker-\ud83e", r"marker-\ud83e\udd"] {
        let input = format!("{prefix},\r\n\"{suffix}");
        assert!(reject(&store, input.as_bytes()).contains("第 2 行意外结束"));
    }
    let repaired = format!(r#"{prefix},"gr\u006fup":""}}]"#);
    assert!(load(&store, &repaired)[1].group.is_empty());
}

#[test]
fn escaped_duplicates_cannot_replace_names_addresses_logins_or_empty_groups() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    tail["group"] = json!("");
    let text = pair(&store, &tail);
    let prefix = text.strip_suffix("}]").unwrap();
    for key in ["name", "host", "username", "group"] {
        for value in [&tail[key], &json!("replacement")] {
            let input = format!(r#"{prefix},"{}":{value}}}]"#, escaped(key));
            assert!(reject(&store, input.as_bytes()).contains("格式错误"));
        }
    }
    assert_eq!(load(&store, &text).len(), 2);
}

#[test]
fn empty_jump_is_not_a_direct_route_and_empty_login_cannot_inherit_sharing() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    tail["jumpProfileId"] = Value::Null;
    let direct = pair(&store, &tail);
    let rows = load(&store, &direct);
    assert_eq!(store.shared_profiles().unwrap(), rows);
    for key in ["jumpProfileId", "username", "keyPath", "auth"] {
        let mut bad = tail.clone();
        bad[key] = json!("");
        reject(&store, pair(&store, &bad).as_bytes());
    }
    tail["username"] = json!("");
    tail["mcp"] = json!(false);
    assert!(load(&store, &pair(&store, &tail))[1].username.is_empty());
    assert_eq!(store.shared_profiles().unwrap(), &rows[..1]);
}

#[test]
fn overflowing_mantissas_and_signed_exponents_cannot_restore_integer_limits() {
    let (_dir, store) = fixture();
    for (key, max) in [("port", "65535"), ("lastUsedAt", "8640000000000000")] {
        let mut tail = row(&store, "tail");
        tail[key] = json!("NUMBER");
        let text = pair(&store, &tail);
        let wire = |token: &str| text.replace(r#""NUMBER""#, token);
        let expected = load(&store, &wire(max));
        for token in [
            &format!("{max}{}e-96", "0".repeat(96)),
            &format!("-{max}{}e-96", "0".repeat(96)),
            "0e+2147483648", "-0e-2147483649", "1e-2147483649", "-1e+2147483648",
            "−1", "１２", "01",
        ] {
            let error = reject(&store, wire(token).as_bytes());
            assert!(!error.contains(token));
        }
        assert_eq!(load(&store, &wire(max)), expected);
    }
}

#[test]
fn file_limit_inside_an_escaped_key_takes_precedence_over_decoding() {
    const LIMIT: usize = 2 * 1024 * 1024;
    let (_dir, store) = fixture();
    let text = pair(&store, &row(&store, "tail"));
    let prefix = text.strip_suffix("}]").unwrap();
    let ending = r#""gr\u006fup":"组"}]"#;
    let mut bytes = format!("{prefix},\r\n").into_bytes();
    let start = bytes.len();
    bytes.resize(LIMIT - ending.len(), b' ');
    bytes.extend_from_slice(ending.as_bytes());
    assert_eq!(bytes.len(), LIMIT);
    assert_eq!(load(&store, std::str::from_utf8(&bytes).unwrap())[1].group, "组");
    // Move the boundary into the hex escape while keeping the same valid prefix.
    bytes.truncate(start);
    let partial = br#""gr\u006"#;
    bytes.resize(LIMIT - partial.len(), b' ');
    bytes.extend_from_slice(partial);
    assert!(reject(&store, &bytes).contains("第 2 行意外结束"));
    bytes.push(b'f');
    assert!(reject(&store, &bytes).contains("2 MiB"));
}

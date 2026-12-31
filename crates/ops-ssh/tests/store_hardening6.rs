//! Only the fixture writes synthetic servers.json bytes. No key or network access.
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

fn unchanged(store: &Store, bytes: &[u8]) {
    assert!(fs::read(store.file()).unwrap() == bytes);
    assert_eq!(fs::read_dir(&store.0).unwrap().count(), 1);
}

fn load(store: &Store, text: &str) -> Vec<Profile> {
    fs::write(store.file(), text).unwrap();
    let rows = store.list().unwrap();
    unchanged(store, text.as_bytes());
    rows
}

fn reject(store: &Store, text: &str) -> String {
    fs::write(store.file(), text).unwrap();
    let error = store.list().err().expect("invalid snapshot accepted");
    assert!(!error.contains("marker"), "diagnostic exposed fixture data");
    assert!(store.get("first").err().as_ref() == Some(&error));
    assert!(store.route("first").err().as_ref() == Some(&error));
    assert!(store.desktop_profiles().err().as_ref() == Some(&error));
    assert!(store.shared_profiles().err().as_ref() == Some(&error));
    unchanged(store, text.as_bytes());
    error
}

fn escape(text: &str) -> String {
    text.encode_utf16().map(|u| format!(r"\u{u:04X}")).collect()
}

#[test]
fn all_noncharacters_fail_alone_and_at_the_decoded_name_limit() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    let mut profile: Profile = serde_json::from_value(tail.clone()).unwrap();
    let ends = (0..=16).flat_map(|plane| [0xfffe, 0xffff].map(|n| (plane << 16) | n));
    for code in (0xfdd0..=0xfdef).chain(ends) {
        let c = char::from_u32(code).unwrap();
        profile.name = c.to_string();
        assert!(profile.validate().is_err(), "U+{code:X}");
        tail["name"] = json!(format!("{}{c}", "x".repeat(128 - c.len_utf8())));
        let raw = pair(&store, &tail);
        let error = reject(&store, &raw);
        assert_eq!(reject(&store, &raw.replace(c, &escape(&profile.name))), error);
    }
}

#[test]
fn noncharacters_in_login_group_tag_or_path_fail_inside_the_byte_budget() {
    let (_dir, store) = fixture();
    let path = store.0.join("marker-").to_str().unwrap().to_owned();
    for (field, limit, start) in [
        ("username", 128, ""), ("group", 64, ""), ("tags", 32, ""), ("keyPath", 4096, &path[..]),
    ] {
        let mut tail = row(&store, "tail");
        let value = format!("{start}{}END", "x".repeat(limit - start.len() - 4));
        tail[field] = match field {
            "tags" => json!(["", "组", format!(" {value}\u{3000}")]),
            "group" => json!(format!("\u{a0}{value} ")),
            _ => json!(value),
        };
        let wire = pair(&store, &tail);
        let valid = wire.replace("END", r"\uDBFF\uDFFD");
        let rows = load(&store, &valid);
        assert_eq!(store.shared_profiles().unwrap(), rows);
        let over = wire.replace("END", r"\uDBFF\uDFFDx");
        assert!(reject(&store, &over).contains(&limit.to_string()));
        for bad in [r"\uDBFF\uDFFE", r"\uDBFF\uDFFF", r"x\uFDD0", r"x\uFDEF", r"xx\u009F"] {
            reject(&store, &wire.replace("END", bad));
        }
    }
}

#[test]
fn matching_noncharacter_ids_and_references_fail_before_graph_resolution() {
    let (_dir, store) = fixture();
    let mut first = row(&store, "first");
    first["jumpProfileId"] = json!("REF");
    for c in ['\u{fdd0}', '\u{fdef}', '\u{ffff}', '\u{1fffe}', '\u{10ffff}'] {
        let id = format!("{}{c}", "x".repeat(128 - c.len_utf8()));
        let hop = row(&store, &id);
        assert!(reject(&store, &pair(&store, &hop)).contains("连接 ID"));
        let linked = json!([first, hop]).to_string().replace("REF", &escape(&id));
        assert!(reject(&store, &linked).contains("跳板机连接 ID"));
    }
}

#[test]
fn neighbors_literal_escapes_and_decoded_duplicates_keep_distinct_meanings() {
    let (_dir, store) = fixture();
    let id = "跳\u{fdcf}\u{fdf0}\u{fffd}\u{1fffd}\u{10fffd}";
    let literal = escape(id);
    let mut first = row(&store, "first");
    first["jumpProfileId"] = json!("REF");
    first["tags"] = json!([id, "REF", r"\uFFFF", r"\uDBFF\uDFFF"]);
    let mut other = row(&store, &literal);
    other["mcp"] = json!(false);
    let wire = json!([first, other, row(&store, id)]).to_string().replace("REF", &literal);
    let rows = load(&store, &wire);
    assert_eq!(rows[0].tags, [id, r"\uFFFF", r"\uDBFF\uDFFF"]);
    assert_eq!(store.route("first").unwrap().profiles()[0], rows[2]);
    assert_eq!(store.shared_profiles().unwrap(), [rows[0].clone(), rows[2].clone()]);
    let duplicate = wire.replace(&json!(literal).to_string(), &format!(r#""{literal}""#));
    assert!(reject(&store, &duplicate).contains("重复"));
}

#[test]
fn empty_or_repeated_tags_cannot_hide_the_last_control_or_noncharacter() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    let mut tags = vec![" 同 "; 15];
    tags.push(" \u{3000}END ");
    tail["tags"] = json!(tags);
    let wire = pair(&store, &tail);
    for end in ["", "同"] {
        assert_eq!(load(&store, &wire.replace("END", end))[1].tags, ["同"]);
    }
    for bad in [r"\uFDEF", r"同\uFFFF", r"\uDBFF\uDFFE", r"同\u0080", r"\u009F同"] {
        reject(&store, &wire.replace("END", bad));
    }
    tags.push("");
    tail["tags"] = json!(tags);
    assert!(reject(&store, &pair(&store, &tail).replace("END", "")).contains("16"));
}

#[test]
fn missing_login_does_not_expose_an_unshared_hop_through_authorization() {
    let (_dir, store) = fixture();
    let mut draft = row(&store, "marker-draft");
    draft["username"] = json!("");
    draft["mcp"] = json!(false);
    let mut target = row(&store, "first");
    target["jumpProfileId"] = draft["id"].clone();
    let wire = json!([target, draft]).to_string();
    load(&store, &wire);
    assert!(store.shared_profiles().unwrap().is_empty());
    for (id, location) in [("first", "第 1 跳"), ("marker-draft", "目标主机")] {
        let route = store.route(id).unwrap();
        for error in [route.authorize().unwrap_err(), route.require_pins().unwrap_err()] {
            assert!(error.contains(location) && error.contains("用户名"));
            assert!(!error.contains("marker"), "draft name disclosed");
        }
    }
    unchanged(&store, wire.as_bytes());
}

#[test]
fn malformed_pin_keeps_the_hop_location_without_echoing_structured_names() {
    let (_dir, store) = fixture();
    let mut target = row(&store, "first");
    target["jumpProfileId"] = json!("middle");
    let mut middle = row(&store, "middle");
    middle["jumpProfileId"] = json!("entry");
    middle["fingerprint"] = json!("marker-invalid");
    for name in [
        ["ssh", "://", "demo", ":", "marker-", "fake", "@host.invalid"].concat(),
        ["pass", "word", "＝", "marker-", "fake"].concat(),
        ["Bearer", " ", "marker-", "fake"].concat(),
    ] {
        middle["name"] = json!(name);
        let wire = json!([target, middle, row(&store, "entry")]).to_string();
        load(&store, &wire);
        for (id, location) in [("first", "第 2 跳"), ("middle", "目标主机")] {
            let route = store.route(id).unwrap();
            let error = route.require_pins().unwrap_err();
            assert!(error.contains(location) && error.contains("SHA256"));
            assert!(!error.contains("marker"), "name or pin disclosed");
            assert!(!route.authorize().unwrap_err().contains("marker"));
        }
        unchanged(&store, wire.as_bytes());
    }
    middle["name"] = json!("入口-02");
    load(&store, &json!([target, middle, row(&store, "entry")]).to_string());
    assert!(store.route("first").unwrap().require_pins().unwrap_err().contains("入口-02"));
}

#[test]
fn last_plane_surrogate_fragments_never_join_across_tag_boundaries() {
    let (_dir, store) = fixture();
    let mut tail = row(&store, "tail");
    tail["tags"] = json!(["marker-tag", "PAIR"]);
    let wire = pair(&store, &tail);
    for bad in [r"\uDBFF\uDBFF", r"\uDFFD\uDBFF", r"\uDBFF\uE000", r#"\uDBFF","\uDFFD"#,
                r"\uDBFF\\uDFFD", r"\uDBFF\uDFFG"] {
        assert!(reject(&store, &wire.replace("PAIR", bad)).contains("格式错误"));
    }
    let valid = wire.replace("PAIR", r"\uDBFF\uDFFDE");
    assert_eq!(load(&store, &valid)[1].tags[1], "\u{10fffd}E");
    // Losing the last D still leaves valid JSON, but the E now completes U+10FFFE.
    reject(&store, &valid.replace("DFFDE", "DFFE"));
}

#[test]
fn a_split_low_surrogate_at_two_mib_is_distinct_from_an_oversize_snapshot() {
    const LIMIT: usize = 2 * 1024 * 1024;
    let (_dir, store) = fixture();
    let wire = pair(&store, &row(&store, "tail"));
    let prefix = wire.strip_suffix("}]").unwrap();
    let start = format!("{prefix},\r\n");
    let padded = |suffix: &str| {
        format!("{start}{}{suffix}", " ".repeat(LIMIT - start.len() - suffix.len()))
    };
    let valid = padded(r#""group":"组\uDBFF\uDFFD"}]"#);
    assert_eq!(valid.len(), LIMIT);
    assert_eq!(load(&store, &valid)[1].group, "组\u{10fffd}");
    let truncated = padded(r#""group":"组\uDBFF\uDFF"#);
    assert!(reject(&store, &truncated).contains("第 2 行意外结束"));
    assert!(reject(&store, &(truncated + "D")).contains("2 MiB"));
    assert_eq!(load(&store, &valid)[1].group, "组\u{10fffd}");
}

#[test]
fn invalid_first_numbers_cannot_be_hidden_by_a_valid_escaped_duplicate() {
    let (_dir, store) = fixture();
    for (key, max, overflow) in [
        ("port", "65535", "65536"),
        ("lastUsedAt", "8640000000000000", "8640000000000001"),
    ] {
        let mut tail = row(&store, "tail");
        tail[key] = json!("NUMBER");
        let wire = pair(&store, &tail);
        let input = |token: &str| wire.replace(r#""NUMBER""#, token);
        let valid = input(max);
        let rows = load(&store, &valid);
        for token in [max, overflow, "-9223372036854775808", "-0.0", "18446744073709551616"] {
            let duplicate = input(&format!(r#"{token},"{}":{max}"#, escape(key)));
            let error = reject(&store, &duplicate);
            assert!(error.contains("格式错误") && !error.contains(token));
        }
        assert_eq!(load(&store, &valid), rows);
    }
}

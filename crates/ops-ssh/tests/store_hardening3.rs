//! Read-only Store calls over synthetic snapshots. No key file or SSH session.
use ops_ssh::{Auth, Profile, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::{tempdir, TempDir};

fn fixture() -> (TempDir, Store) {
    let dir = tempdir().unwrap();
    let store = Store(dir.path().into());
    (dir, store)
}

fn row(id: &str) -> Value {
    json!({
        "id": id, "name": "测试", "host": "example.invalid", "port": 22,
        "username": "demo", "auth": Auth::Password
    })
}

fn load(store: &Store, bytes: &[u8]) -> Vec<Profile> {
    fs::write(store.file(), bytes).unwrap();
    let rows = store.list().unwrap();
    assert!(fs::read(store.file()).unwrap() == bytes);
    rows
}

fn reject(store: &Store, bytes: &[u8]) -> String {
    fs::write(store.file(), bytes).unwrap();
    let error = store.list().unwrap_err();
    // Even a lookup of a valid first row must check the rest of the snapshot.
    assert_eq!(store.get("first").unwrap_err(), error);
    assert_eq!(store.route("first").unwrap_err(), error);
    assert_eq!(store.desktop_profiles().unwrap_err(), error);
    assert_eq!(store.shared_profiles().unwrap_err(), error);
    assert!(fs::read(store.file()).unwrap() == bytes);
    assert_eq!(fs::read_dir(&store.0).unwrap().count(), 1);
    error
}

fn pair(second: &Value) -> Vec<u8> {
    serde_json::to_vec(&[row("first"), second.clone()]).unwrap()
}

#[test]
fn only_json_whitespace_can_surround_an_empty_list() {
    let (_dir, store) = fixture();
    for text in ["\u{feff}", "\u{a0}\u{3000}", "\u{feff}[]", "[\u{200b}]", "[]\0", "[]\u{2028}"] {
        reject(&store, text.as_bytes());
    }
    assert!(load(&store, b" \n[\t\r\n ]\r\n").is_empty());
    assert!(store.desktop_profiles().unwrap().is_empty());
    assert!(store.shared_profiles().unwrap().is_empty());
}

#[test]
fn the_final_bracket_must_fit_even_when_the_prefix_is_a_complete_record() {
    const LIMIT: usize = 2 * 1024 * 1024;
    let (_dir, store) = fixture();
    let mut second = row("tail");
    second["lastUsedAt"] = json!(8_640_000_000_000_000_u64);
    let payload = pair(&second);
    let mut bytes = vec![b' '; LIMIT + 1 - payload.len()];
    bytes.extend(payload);
    assert!(reject(&store, &bytes[..LIMIT]).contains("意外结束"));
    assert!(reject(&store, &bytes).contains("2 MiB"));
    assert_eq!(load(&store, &bytes[1..])[1].id, "tail");
}

#[test]
fn truncated_optional_values_report_eof_without_exposing_the_record() {
    let (_dir, store) = fixture();
    let mut tail = row("private-fixture-label").to_string();
    assert_eq!(tail.pop(), Some('}'));
    for suffix in [r#""lastUsedAt":-"#, r#""lastUsedAt":1e+"#, r#""favorite":fals"#,
                   r#""jumpProfileId":nul"#, r#""tags":["\ud83e\udd"#] {
        let text = format!("[{},\n{tail},\n{suffix}", row("first"));
        let error = reject(&store, text.as_bytes());
        assert!(error.contains("第 3 行意外结束"), "{error}");
        assert!(!error.contains("private-fixture-label"));
    }
}

#[test]
fn integer_endpoints_survive_desktop_sorting_and_a_failed_reload() {
    let (_dir, store) = fixture();
    let mut first = row("first");
    first["port"] = json!(1);
    first["lastUsedAt"] = json!(0);
    let mut second = row("tail");
    second["port"] = json!(u16::MAX);
    second["lastUsedAt"] = json!(8_640_000_000_000_000_u64);
    let input = json!([first, second]).to_string();
    let rows = load(&store, input.as_bytes());
    assert_eq!((rows[0].port, rows[0].last_used_at), (1, Some(0)));
    assert_eq!((rows[1].port, rows[1].last_used_at), (65535, Some(8_640_000_000_000_000)));
    assert_eq!(store.desktop_profiles().unwrap(), [rows[1].clone(), rows[0].clone()]);
    for (limit, overflow) in [("65535", "65536"), ("8640000000000000", "8640000000000001")] {
        reject(&store, input.replace(limit, overflow).as_bytes());
    }
    assert_eq!(load(&store, input.as_bytes()), rows);
}

#[test]
fn signed_zero_underflow_and_oversized_tokens_never_become_unsigned_integers() {
    let (_dir, store) = fixture();
    // Insert raw tokens to avoid rounding or normalizing them in the fixture.
    for field in ["port", "lastUsedAt"] {
        let mut second = row("tail");
        second[field] = json!("NUMBER");
        let input = json!([row("first"), second]).to_string();
        for token in [
            "-0", "-1", "-9223372036854775809", "1e0", "1e-9999", "1e9999",
            "18446744073709551615", "18446744073709551616", &"9".repeat(4096),
        ] {
            let error = reject(&store, input.replace(r#""NUMBER""#, token).as_bytes());
            assert!(!error.contains("999999999"));
        }
    }
}

#[test]
fn escaped_duplicate_optional_keys_are_rejected_even_after_null_or_false() {
    let (_dir, store) = fixture();
    let mut tail = row("tail").to_string();
    assert_eq!(tail.pop(), Some('}'));
    for fields in [
        r#""lastUsedAt":null,"\u006castUsedAt":0"#,
        r#""favorite":false,"fav\u006frite":false"#,
        r#""jumpProfileId":null,"jumpProfile\u0049d":"first""#,
        r#""keyPath":null,"\u006beyPath":null"#,
        r#""tags":[],"t\u0061gs":["new"]"#,
    ] {
        let text = format!("[{},{tail},{fields}}}]", row("first"));
        reject(&store, text.as_bytes());
    }
}

#[test]
fn ids_and_jump_references_compare_decoded_text_without_unicode_folding() {
    let (_dir, store) = fixture();
    let id = "🧭".repeat(32);
    let mut target = row("first");
    target["jumpProfileId"] = json!("REF");
    let escaped = r"\ud83e\udded".repeat(32);
    let text = json!([target, row(&id)]).to_string().replace("REF", &escaped);
    let rows = load(&store, text.as_bytes());
    assert_eq!(rows[0].jump_profile_id.as_deref(), Some(id.as_str()));
    assert_eq!(store.route("first").unwrap().profiles()[0].id, id);

    let duplicate = json!([row("first"), row(&id), row("REF")]).to_string().replace("REF", &escaped);
    assert!(reject(&store, duplicate.as_bytes()).contains("重复"));
    let overlong = json!([row("first"), row("REFx")]).to_string().replace("REF", &escaped);
    assert!(reject(&store, overlong.as_bytes()).contains("ID"));
    let distinct = json!([row("é"), row("e\u{301}")]).to_string();
    assert_eq!(load(&store, distinct.as_bytes()).len(), 2);
    assert_eq!(store.get("e\u{301}").unwrap().id, "e\u{301}");
}

#[test]
fn invalid_jump_references_fail_before_link_diagnostics() {
    let (_dir, store) = fixture();
    let mut target = row("tail");
    target["name"] = json!("private-fixture-label");
    let overlong = format!("{}x", "🧭".repeat(32));
    for id in [&overlong[..], " \u{3000}", "first\u{202e}", "\u{200b}first"] {
        target["jumpProfileId"] = json!(id);
        let error = reject(&store, &pair(&target));
        assert!(error.contains("跳板机") && !error.contains("private-fixture-label"), "{error}");
    }
}

#[test]
fn visible_modifiers_and_bidi_letters_survive_normalization_at_tag_limits() {
    let (_dir, store) = fixture();
    let mut tail = row("tail");
    let group = "🌏".repeat(16);
    let tag = "🌱".repeat(8);
    tail["name"] = json!("测试👩\u{200d}💻 العربية ✈\u{fe0f}");
    tail["username"] = json!("می\u{200c}روم");
    tail["group"] = json!(format!("\u{3000}{group}\u{a0}"));
    let mut tags = vec![format!(" {tag} "), "é".into(), "e\u{301}".into(), tag.clone()];
    tags.resize(16, "\u{3000}".into());
    tail["tags"] = json!(tags);
    let rows = load(&store, &pair(&tail));
    assert_eq!(rows[1].name, tail["name"].as_str().unwrap());
    assert_eq!(rows[1].username, tail["username"].as_str().unwrap());
    assert_eq!(rows[1].group, group);
    assert_eq!(rows[1].tags, [tag.as_str(), "é", "e\u{301}"]);

    tags.push(tag.clone());
    tail["tags"] = json!(tags);
    assert!(reject(&store, &pair(&tail)).contains("16"));
    tail["tags"] = json!([tag, format!(" {tag}x ")]);
    assert!(reject(&store, &pair(&tail)).contains("32"));
    tail["tags"] = json!([]);
    tail["group"] = json!(format!(" {group}x "));
    assert!(reject(&store, &pair(&tail)).contains("64"));
}

#[test]
fn username_and_absolute_path_limits_measure_decoded_bytes_without_key_io() {
    let (_dir, store) = fixture();
    let mut tail = row("tail");
    tail["auth"] = json!(Auth::Key);
    let prefix = store.0.join("unused-").to_str().unwrap().to_owned();
    let path = format!("{prefix}{}🌐", "a".repeat(4096 - prefix.len() - 4));
    tail["keyPath"] = json!(path);
    let username = "🌐".repeat(32);
    tail["username"] = json!(username);
    let text = json!([row("first"), tail]).to_string().replace('🌐', r"\ud83c\udf10");
    let rows = load(&store, text.as_bytes());
    assert_eq!(rows[1].username, username);
    assert_eq!(rows[1].key_path.as_deref(), Some(path.as_str()));
    for (field, value, limit) in [("username", username, "128"), ("keyPath", path, "4096")] {
        let mut invalid = tail.clone();
        invalid[field] = json!(format!("{value}x"));
        let error = reject(&store, &pair(&invalid));
        assert!(error.contains(limit) && !error.contains(&value), "{error}");
    }
}

#[test]
fn decoded_directional_and_line_controls_cannot_hide_in_profile_fields() {
    let (_dir, store) = fixture();
    for field in ["name", "username", "group", "tags", "keyPath", "id"] {
        let mut tail = row("tail");
        tail[field] = match field {
            "tags" => json!(["ok", "okMARK"]),
            "keyPath" => {
                tail["auth"] = json!(Auth::Key);
                json!(store.0.join("unused-MARK"))
            }
            _ => json!("MARK测试"),
        };
        let input = json!([row("first"), tail]).to_string();
        for code in [
            "0000", "001b", "007f", "0085", "061c", "200b", "200e", "200f", "2028",
            "2029", "202a", "202b", "202c", "202d", "202e", "2060", "2066", "2067",
            "2068", "2069", "feff",
        ] {
            let text = input.replace("MARK", &format!(r"\u{code}"));
            let error = reject(&store, text.as_bytes());
            assert!(!error.contains("测试") && !error.contains("unused-"), "{field} U+{code}: {error}");
        }
    }
}

#[test]
fn empty_imported_login_does_not_bypass_text_checks() {
    let (_dir, store) = fixture();
    let mut tail = row("tail");
    tail["username"] = json!("");
    tail["name"] = json!("مخدم");
    assert_eq!(load(&store, &pair(&tail))[1].username, "");
    for field in ["name", "group", "tags"] {
        let mut invalid = tail.clone();
        let hidden = "مخدم\u{2069}";
        invalid[field] = if field == "tags" { json!([hidden]) } else { json!(hidden) };
        let profile: Profile = serde_json::from_value(invalid.clone()).unwrap();
        assert!(profile.validate().is_err(), "{field}");
        reject(&store, &pair(&invalid));
    }
}

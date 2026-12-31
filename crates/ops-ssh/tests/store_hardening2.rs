//! Public Store operations on isolated JSON fixtures. No SSH or key files.
use ops_ssh::{Auth, ImportSummary, Profile, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::{tempdir, TempDir};

fn server(id: &str) -> Value {
    json!({
        "id": id, "name": id, "host": format!("{id}.invalid"),
        "port": 22, "username": "demo", "auth": Auth::Password
    })
}

fn seeded() -> (TempDir, Store) {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    fs::write(db.file(), json!([server("local")]).to_string()).unwrap();
    (dir, db)
}

fn reject_snapshot(db: &Store, bytes: &[u8]) -> String {
    fs::write(db.file(), bytes).unwrap();
    let error = db.list().unwrap_err();
    assert_eq!(db.set_favorite("local", true).unwrap_err(), error);
    assert_eq!(fs::read(db.file()).unwrap(), bytes);
    error
}

fn reject_import(db: &Store, bytes: &[u8]) -> String {
    let path = db.0.join("input.json");
    fs::write(&path, bytes).unwrap();
    let before = fs::read(db.file()).unwrap();
    let error = db.import_backup(&path).unwrap_err();
    assert_eq!(fs::read(db.file()).unwrap(), before);
    assert_eq!(fs::read(path).unwrap(), bytes);
    error
}

#[test]
fn every_incomplete_prefix_including_split_utf8_and_escapes_is_rejected() {
    let (_dir, db) = seeded();
    let rows = format!(
        r#"[{},{{"name":"测试\ud83c\udf10","id":"tail","port":22,
        "host":"tail.invalid","username":"demo","auth":{}}}]"#,
        server("local"), json!(Auth::Password)
    );
    let bytes = rows.as_bytes();
    for end in 0..bytes.len() {
        fs::write(db.file(), &bytes[..end]).unwrap();
        assert!(db.list().is_err(), "accepted prefix of {end} bytes");
        assert_eq!(fs::read(db.file()).unwrap(), &bytes[..end]);
    }
    fs::write(db.file(), bytes).unwrap();
    assert_eq!(db.get("tail").unwrap().name, "测试🌐");
}

#[test]
fn eof_after_a_line_break_reports_the_line_without_column_zero() {
    let (_dir, db) = seeded();
    let broken = format!("[\r\n{},\r\n", server("local"));
    let error = reject_snapshot(&db, broken.as_bytes());
    assert!(error.contains("第 3 行意外结束"), "{error}");
    assert!(!error.contains("第 0 列"));
}

#[test]
fn damaged_json_reports_location_without_echo_and_blocks_import_and_export_until_repair() {
    let (_dir, db) = seeded();
    let input = db.0.join("input.json");
    let output = db.0.join("output.json");
    fs::write(&input, json!({"version": 1, "servers": [server("new")]}).to_string()).unwrap();
    let original = fs::read(db.file()).unwrap();
    let marker = "untrusted-tail";
    let deep = format!("{}0{}", "[".repeat(160), "]".repeat(160));
    for value in [r#""\ud800x""#, r#""\udfff""#, r#""\q""#, "1e", &deep] {
        let damaged = format!("[\n{},\n{{\"{marker}\":{value}}}]", server("local"));
        let error = reject_snapshot(&db, damaged.as_bytes());
        assert!(error.contains("第 3 行") && error.contains("列"), "{error}");
        assert!(!error.contains(marker));
        assert_eq!(db.import_backup(&input).unwrap_err(), error);
        assert_eq!(db.export_backup(&output).unwrap_err(), error);
        assert!(!output.exists());
        assert_eq!(fs::read(db.file()).unwrap(), damaged.as_bytes());
    }
    assert!(!fs::read_to_string(db.0.join("audit.jsonl")).unwrap().contains(marker));
    fs::write(db.file(), original).unwrap();
    assert_eq!(db.import_backup(&input).unwrap().imported, 1);
    assert_eq!(db.export_backup(&output).unwrap(), 2);
}

// The bad row would match the existing login on import. It must still be decoded.
fn reject_row(row: Value) -> String {
    let (_dir, db) = seeded();
    let backup = json!({"version": 1, "servers": [server("new"), row]});
    reject_import(&db, &serde_json::to_vec(&backup).unwrap());
    let rows = json!([server("local"), row]);
    reject_snapshot(&db, &serde_json::to_vec(&rows).unwrap())
}

fn alias() -> Value {
    let mut row = server("alias");
    row["host"] = json!("LOCAL.invalid");
    row
}

#[test]
fn missing_required_fields_are_not_treated_as_legacy_defaults() {
    for field in ["id", "name", "host", "port", "username", "auth"] {
        let mut row = alias();
        row.as_object_mut().unwrap().remove(field).unwrap();
        let error = reject_row(row);
        assert!(error.contains(&format!("第 2 条连接缺少字段 {field}")), "{error}");
    }
}

#[test]
fn wrong_field_types_fail_even_on_skipped_logins() {
    for (field, value) in [
        ("id", json!(5)), ("name", json!(["demo"])), ("host", Value::Null),
        ("port", json!(22.0)), ("username", json!(false)), ("auth", json!(1)),
        ("auth", json!("unknown")), ("keyPath", json!([])), ("fingerprint", json!(42)),
        ("mcp", Value::Null), ("mcp", json!("false")), ("jumpProfileId", json!({})),
    ] {
        let mut row = alias();
        let non_string_auth = field == "auth" && !value.is_string();
        row[field] = value;
        let error = reject_row(row);
        if non_string_auth {
            assert!(error.contains("第 2 条连接的 auth 须为字符串"), "{error}");
        }
        assert!(!error.contains("unknown"));
    }
}

#[test]
fn nullable_fields_accept_null_but_explicit_bad_local_metadata_cannot_default() {
    let (_dir, db) = seeded();
    let expected = db.list().unwrap();
    let mut row = server("local");
    for field in ["keyPath", "fingerprint", "jumpProfileId", "lastUsedAt"] {
        row[field] = Value::Null;
    }
    fs::write(db.file(), json!([row]).to_string()).unwrap();
    assert_eq!(db.list().unwrap(), expected);
    for (key, value) in [
        ("favorite", Value::Null), ("lastUsedAt", json!("0")), ("lastUsedAt", json!(1.5)),
    ] {
        let mut invalid = row.clone();
        invalid[key] = value;
        reject_snapshot(&db, &serde_json::to_vec(&[invalid]).unwrap());
    }
}

#[test]
fn name_limit_counts_decoded_utf8_and_reports_overflow_on_create_edit_and_reload() {
    let (_dir, db) = seeded();
    let mut saved = db.get("local").unwrap();
    for name in ["x".repeat(128), "🌐".repeat(32), "界".repeat(42) + "é"] {
        assert_eq!(name.len(), 128);
        saved.name = name.clone();
        saved = db.save(saved).unwrap();
        assert_eq!(db.get("local").unwrap(), saved);
        let before = fs::read(db.file()).unwrap();
        let mut bad = Profile { name: name + "x", ..saved.clone() };
        for id in ["local", ""] {
            bad.id = id.into();
            let error = db.save(bad.clone()).unwrap_err();
            assert!(error.contains("128 个 UTF-8 字节"), "{error}");
            assert!(!error.contains(&bad.name));
            assert_eq!(fs::read(db.file()).unwrap(), before);
        }
        bad.id = "imported".into();
        bad.username.clear();
        let bytes = serde_json::to_vec(&[saved.clone(), bad]).unwrap();
        let error = reject_snapshot(&db, &bytes);
        assert!(error.contains("128 个 UTF-8 字节"), "{error}");
        fs::write(db.file(), before).unwrap();
    }
}

#[test]
fn overlong_escaped_name_on_a_duplicate_blocks_the_whole_batch() {
    let (_dir, db) = seeded();
    let backup = json!({"version": 1, "servers": [server("new"), alias()]}).to_string();
    let escaped = r"\ud83c\udf10".repeat(32);
    let input = backup.replace(r#""name":"alias""#, &format!(r#""name":"{escaped}x""#));
    let error = reject_import(&db, input.as_bytes());
    assert!(error.contains("第 2 条") && error.contains("128 个 UTF-8 字节"), "{error}");
    let path = db.0.join("input.json");
    fs::write(&path, input.replace(r#"\udf10x""#, r#"\udf10""#)).unwrap();
    assert_eq!(db.import_backup(&path).unwrap(), ImportSummary { imported: 1, skipped: 1 });
}

#[test]
fn ipv6_aliases_merge_by_address_preserving_first_rows_and_case_sensitive_users() {
    let (_dir, db) = seeded();
    let mut local = server("local");
    local["host"] = json!("2001:db8::a");
    local["favorite"] = json!(true);
    local["lastUsedAt"] = json!(42);
    fs::write(db.file(), json!([local]).to_string()).unwrap();
    let local = db.get("local").unwrap();
    let mut alias = server("alias");
    alias["host"] = json!("2001:0DB8:0:0:0:0:0:000A");
    let mut first = server("first");
    first["host"] = alias["host"].clone();
    first["username"] = json!("Demo");
    first["jumpProfileId"] = json!("alias");
    first["tags"] = json!(["keep"]);
    let mut other = server("other");
    other["host"] = json!("2001:db8::a");
    other["username"] = json!("Demo");
    other["tags"] = json!(["skip"]);
    let mut target = server("target");
    target["jumpProfileId"] = json!("other");
    let path = db.0.join("v1.json");
    let backup = json!({"version": 1, "servers": [target, first, other, alias]});
    fs::write(&path, backup.to_string()).unwrap();
    assert_eq!(db.import_backup(&path).unwrap(), ImportSummary { imported: 2, skipped: 2 });
    let reopened = Store(db.0.clone());
    assert_eq!(reopened.get("local").unwrap(), local);
    assert_eq!(reopened.get("first").unwrap().tags, ["keep"]);
    let route = reopened.route("target").unwrap();
    let ids: Vec<_> = route.profiles().iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ids, ["local", "first", "target"]);
    let before = fs::read(db.file()).unwrap();
    assert_eq!(reopened.import_backup(&path).unwrap(), ImportSummary { imported: 0, skipped: 4 });
    assert_eq!(fs::read(db.file()).unwrap(), before);
}

#[test]
fn numeric_lookalikes_and_escaped_duplicate_version_keys_cannot_trigger_a_merge() {
    let (_dir, db) = seeded();
    let servers = json!([server("new")]);
    for version in [
        "null", "true", "{}", "[1]", "-1", "1.0", "1e0", "4294967297",
        "18446744073709551616", "1e400", r#"2,"versi\u006fn":1"#, r#"1,"versi\u006fn":2"#,
    ] {
        let input = format!(r#"{{"version":{version},"servers":{servers}}}"#);
        reject_import(&db, input.as_bytes());
    }
    let path = db.0.join("input.json");
    fs::write(&path, format!(r#"{{"versi\u006fn":1,"servers":{servers}}}"#)).unwrap();
    assert_eq!(db.import_backup(&path).unwrap().imported, 1);
}

#[test]
fn version_belongs_only_to_the_backup_envelope() {
    let (_dir, db) = seeded();
    let envelope = json!({"version": 1, "servers": [server("local")]});
    reject_snapshot(&db, &serde_json::to_vec(&envelope).unwrap());
    let mut row = alias();
    row["version"] = json!(1);
    reject_row(row);
}

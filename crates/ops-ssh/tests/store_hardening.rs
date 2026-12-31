use ops_ssh::{Auth, Profile, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

const LIMIT: usize = 2 * 1024 * 1024;
const MARKER: &str = "synthetic-value-for-storage-tests";

fn legacy(id: &str) -> Value {
    json!({
        "id": id, "name": "示例", "host": "example.invalid",
        "port": 22, "username": "demo", "auth": "password"
    })
}

fn draft() -> Profile {
    serde_json::from_value(legacy("")).unwrap()
}

// A valid first row must never be returned or changed when a later row is bad.
fn reject_snapshot(db: &Store, bytes: &[u8]) {
    fs::write(db.file(), bytes).unwrap();
    let error = db.list().unwrap_err();
    assert!(!error.contains(MARKER));
    assert_eq!(db.get("first").unwrap_err(), error);
    assert_eq!(db.route("first").unwrap_err(), error);
    assert_eq!(db.save(draft()).unwrap_err(), error);
    assert_eq!(db.set_favorite("first", true).unwrap_err(), error);
    assert_eq!(db.delete("first").unwrap_err(), error);
    assert_eq!(fs::read(db.file()).unwrap(), bytes);
}

#[test]
fn missing_store_is_empty_until_first_save_and_last_delete_keeps_an_array() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().join("new"));
    assert!(db.list().unwrap().is_empty());
    assert!(db.desktop_profiles().unwrap().is_empty());
    assert!(db.shared_profiles().unwrap().is_empty());
    assert!(db.get("missing").is_err());
    assert!(!db.0.exists());

    let saved = db.save(draft()).unwrap();
    assert!(!saved.id.is_empty());
    assert_eq!(Store(db.0.clone()).get(&saved.id).unwrap(), saved);
    db.delete(&saved.id).unwrap();
    assert_eq!(fs::read(db.file()).unwrap(), b"[]");
}

#[test]
fn legacy_defaults_and_imported_empty_login_survive_a_metadata_update() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut second = legacy("other");
    second["username"] = json!("");
    second["tags"] = json!([" A ", "A", "a"]);
    let original = json!([legacy("first"), second]).to_string();
    fs::write(db.file(), &original).unwrap();
    let rows = db.list().unwrap();
    assert!(rows[0].group.is_empty() && rows[0].tags.is_empty());
    assert!(!rows[0].favorite && !rows[0].mcp && rows[0].last_used_at.is_none());
    assert_eq!(rows[1].tags, ["A", "a"]);
    assert!(db.save(rows[1].clone()).is_err());
    assert_eq!(fs::read_to_string(db.file()).unwrap(), original);
    db.set_favorite("first", true).unwrap();
    assert_eq!(db.get("other").unwrap(), rows[1]);
}

#[test]
fn empty_truncated_invalid_utf8_and_trailing_data_block_changes_until_repaired() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let valid = json!([legacy("first")]).to_string();
    let truncated = format!("[{},{{\"id\":\"tail", legacy("first"));
    let trailing = format!("{valid} []");
    for bytes in [
        b"".as_slice(), b" \r\n", b"[}", b"null", b"{}", b"[null]", b"[\"\xff\"]",
        truncated.as_bytes(), trailing.as_bytes(),
    ] {
        reject_snapshot(&db, bytes);
    }
    fs::write(db.file(), valid).unwrap();
    db.set_favorite("first", true).unwrap();
    assert!(db.get("first").unwrap().favorite);
}

#[test]
fn positional_profiles_and_object_auth_are_not_wire_formats() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let positional = json!([
        "other", "示例", "", [], "example.invalid", 22, "demo", "password",
        null, null, false, null, false, null
    ]);
    reject_snapshot(&db, &serde_json::to_vec(&[legacy("first"), positional]).unwrap());
    let mut other = legacy("other");
    other["auth"] = json!({"password": null});
    reject_snapshot(&db, &serde_json::to_vec(&[legacy("first"), other]).unwrap());
}

#[test]
fn duplicate_keys_and_unknown_fields_are_neither_accepted_nor_copied_to_audit() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let duplicate = format!(r#"[{},{{"id":"hidden","\u0069d":"other","name":"demo",
        "host":"example.invalid","port":22,"username":"demo","auth":"password"}}]"#,
        legacy("first"));
    reject_snapshot(&db, duplicate.as_bytes());
    for key in ["futureField", "password", "passphrase", "privateKey", "token"] {
        let mut row = legacy("other");
        row[key] = json!(MARKER);
        assert!(serde_json::from_value::<Profile>(row.clone()).is_err());
        reject_snapshot(&db, &serde_json::to_vec(&[legacy("first"), row]).unwrap());
    }
    let audit = fs::read_to_string(db.0.join("audit.jsonl")).unwrap();
    assert!(!audit.contains(MARKER));
}

#[test]
fn duplicate_blank_control_and_oversize_ids_reject_the_whole_file() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    for id in ["first", "", "　 ", "broken\nid", &"x".repeat(129)] {
        let rows = [legacy("first"), legacy(id)];
        reject_snapshot(&db, &serde_json::to_vec(&rows).unwrap());
    }
    let id = "x".repeat(128);
    fs::write(db.file(), json!([legacy(&id), legacy(&id.to_uppercase())]).to_string()).unwrap();
    assert_eq!(db.list().unwrap().len(), 2);
}

#[test]
fn blank_names_block_both_changes_and_loading_persisted_rows() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let saved = db.save(draft()).unwrap();
    let before = fs::read(db.file()).unwrap();
    for name in ["", " ", "　\t", "\u{a0}"] {
        for mut candidate in [draft(), saved.clone()] {
            candidate.name = name.into();
            assert!(db.save(candidate).is_err());
            assert_eq!(fs::read(db.file()).unwrap(), before);
        }
        let mut other = legacy("other");
        other["name"] = json!(name);
        reject_snapshot(&db, &serde_json::to_vec(&[legacy("first"), other]).unwrap());
        fs::write(db.file(), &before).unwrap();
    }
}

#[test]
fn credential_values_and_editor_supplied_fingerprints_do_not_reach_store_or_audit() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().join("data"));
    let key = dir.path().join("fake-key");
    fs::write(&key, MARKER).unwrap();
    let mut row = draft();
    row.fingerprint = Some(MARKER.into());
    let saved = db.save(row.clone()).unwrap();
    assert!(saved.fingerprint.is_none());
    row.key_path = Some(key.to_str().unwrap().to_owned());
    assert!(db.save(row.clone()).is_err());
    row.auth = Auth::Key;
    db.save(row).unwrap();
    let bytes = fs::read_to_string(db.file()).unwrap();
    let rows: Vec<Value> = serde_json::from_str(&bytes).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["auth"], "password");
    assert_eq!(rows[1]["auth"], "key");
    assert_eq!(rows[1]["keyPath"], json!(key));
    for row in rows {
        for field in ["password", "passphrase", "privateKey", "token"] {
            assert!(row.get(field).is_none());
        }
    }
    let audit = fs::read_to_string(db.0.join("audit.jsonl")).unwrap();
    assert!(!bytes.contains(MARKER) && !audit.contains(MARKER));
    assert!(!audit.contains("fake-key"));
}

#[test]
fn malformed_pin_is_diagnosable_but_cannot_be_rewritten_with_an_unrelated_edit() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut other = legacy("other");
    other["fingerprint"] = json!(MARKER);
    let original = json!([legacy("first"), other]).to_string();
    fs::write(db.file(), &original).unwrap();
    let route = db.route("other").unwrap();
    assert!(route.require_pins().unwrap_err().contains("SHA256"));
    let error = db.set_favorite("first", true).unwrap_err();
    assert!(!error.contains(MARKER));
    assert!(db.save(draft()).is_err());
    assert_eq!(fs::read_to_string(db.file()).unwrap(), original);
}

#[test]
fn read_limit_includes_trailing_whitespace_and_preserves_the_extra_byte() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut bytes = b"[]".to_vec();
    bytes.resize(LIMIT, b' ');
    fs::write(db.file(), &bytes).unwrap();
    assert!(db.list().unwrap().is_empty());
    bytes.push(b' ');
    fs::write(db.file(), &bytes).unwrap();
    assert!(db.list().unwrap_err().contains("2 MiB"));
    assert!(db.save(draft()).is_err());
    assert!(fs::read(db.file()).unwrap() == bytes);
}

#[test]
fn encoded_size_failure_preserves_last_snapshot_then_smaller_edit_succeeds() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut row = draft();
    row.auth = Auth::Key;
    row.key_path = Some(dir.path().join("unused").to_str().unwrap().into());
    let mut rows = vec![row; 512];
    for (i, row) in rows.iter_mut().enumerate() {
        row.id = i.to_string();
    }
    // Spread padding over valid path strings so the pretty JSON fits exactly.
    let padding = LIMIT - serde_json::to_vec_pretty(&rows).unwrap().len();
    let count = rows.len();
    for (i, row) in rows.iter_mut().enumerate() {
        let extra = padding / count + usize::from(i < padding % count);
        row.key_path.as_mut().unwrap().push_str(&"x".repeat(extra));
    }
    let original = serde_json::to_vec_pretty(&rows).unwrap();
    assert_eq!(original.len(), LIMIT);
    fs::write(db.file(), &original).unwrap();
    assert!(db.set_favorite("0", true).unwrap_err().contains("2 MiB"));
    assert!(fs::read(db.file()).unwrap() == original);
    let mut smaller = db.get("0").unwrap();
    smaller.key_path = Some(dir.path().join("short").to_str().unwrap().into());
    db.save(smaller).unwrap();
    db.set_favorite("0", true).unwrap();
    assert!(db.get("0").unwrap().favorite);
}

#[test]
fn directory_in_place_of_servers_file_is_left_alone_and_retry_succeeds() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    fs::create_dir(db.file()).unwrap();
    let child = db.file().join("keep");
    fs::write(&child, b"unchanged").unwrap();
    assert!(db.list().is_err());
    assert!(db.save(draft()).is_err());
    assert_eq!(fs::read(&child).unwrap(), b"unchanged");
    fs::rename(db.file(), dir.path().join("aside")).unwrap();
    let saved = db.save(draft()).unwrap();
    assert_eq!(db.list().unwrap(), [saved]);
}

#[cfg(unix)]
#[test]
fn existing_and_dangling_symlinks_are_not_followed_or_replaced() {
    use std::os::unix::fs::symlink;
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let target = dir.path().join("other");
    symlink(&target, db.file()).unwrap();
    assert!(db.list().is_err());
    assert!(db.save(draft()).is_err());
    assert!(db.file().is_symlink() && !target.exists());
    fs::write(&target, b"[]").unwrap();
    assert!(db.list().is_err());
    assert!(db.save(draft()).is_err());
    assert!(db.file().is_symlink());
    assert_eq!(fs::read(target).unwrap(), b"[]");
}

#[cfg(unix)]
#[test]
fn successful_update_replaces_the_file_without_truncating_an_open_reader() {
    use std::{io::Read, os::unix::fs::PermissionsExt};
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let original = json!([legacy("first")]).to_string();
    fs::write(db.file(), &original).unwrap();
    let mut old = fs::File::open(db.file()).unwrap();
    db.set_favorite("first", true).unwrap();
    let mut bytes = String::new();
    old.read_to_string(&mut bytes).unwrap();
    assert_eq!(bytes, original);
    assert!(db.get("first").unwrap().favorite);
    assert_eq!(fs::metadata(db.file()).unwrap().permissions().mode() & 0o077, 0);
    assert_eq!(fs::read_dir(&db.0).unwrap().count(), 1);
}

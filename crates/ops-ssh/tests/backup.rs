use ops_ssh::{Auth, ImportSummary, Profile, Store};
use serde_json::{json, Value};
use std::{fs, path::Path};
use tempfile::tempdir;

fn fixture(dir: &Path) -> Profile {
    Profile {
        id: "example".into(),
        name: "测试连接".into(),
        group: "生产".into(),
        tags: vec!["Web".into(), "华东".into()],
        host: "example.com".into(),
        port: 22,
        username: "dev".into(),
        auth: Auth::Key,
        key_path: Some(dir.join("unused-key").to_str().unwrap().into()),
        fingerprint: Some(format!("SHA256:{}", "A".repeat(43))),
        jump_profile_id: None,
        favorite: false, last_used_at: None,
        mcp: true,
    }
}

fn write_json(path: &Path, data: &Value) {
    fs::write(path, serde_json::to_vec(data).unwrap()).unwrap();
}

#[test]
fn round_trip_preserves_metadata_and_leaves_local_permissions_intact() {
    let dir = tempdir().unwrap();
    let source = Store(dir.path().join("source"));
    let target = Store(dir.path().join("target"));
    let path = dir.path().join("backup.json");
    let mut key = fixture(dir.path());
    key.id.clear();
    let saved = source.save(key.clone()).unwrap();
    let pinned = source.pin(&saved, key.fingerprint.as_deref().unwrap()).unwrap();
    let password = source.save(Profile {
        auth: Auth::Password, key_path: None, mcp: false, host: "192.0.2.12".into(), ..key
    }).unwrap();

    assert_eq!(source.export_backup(&path).unwrap(), 2);
    let data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(data["version"], 1);
    assert_eq!(data.as_object().unwrap().len(), 2);
    for row in data["servers"].as_array().unwrap() {
        let fields = row.as_object().unwrap();
        assert_eq!(fields.len(), 12);
        for field in ["id", "name", "group", "tags", "host", "port", "username", "auth", "keyPath", "fingerprint", "jumpProfileId", "mcp"] {
            assert!(fields.contains_key(field));
        }
        assert_eq!(row["mcp"], false);
    }
    source.get(&pinned.id).unwrap().authorize().unwrap();
    assert_eq!(target.import_backup(&path).unwrap(), ImportSummary { imported: 2, skipped: 0 });
    let mut expected = pinned;
    expected.mcp = false;
    assert_eq!(target.list().unwrap(), vec![expected, password]);
}

#[test]
fn inbound_permission_is_never_trusted() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("in.json");
    let p = fixture(dir.path());
    p.authorize().unwrap();
    write_json(&path, &json!({"version":1,"servers":[p]}));
    db.import_backup(&path).unwrap();
    let imported = db.get(&p.id).unwrap();
    assert!(!imported.mcp);
    assert!(imported.authorize().is_err());
}

#[test]
fn credentials_and_unknown_fields_reject_the_entire_document() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("in.json");
    let p = fixture(dir.path());
    for field in ["password", "secret", "passphrase", "privateKey", "unknown"] {
        for root in [true, false] {
            let mut data = json!({"version":1,"servers":[p,p]});
            let object = if root { &mut data } else { &mut data["servers"][1] };
            object[field] = Value::Null;
            write_json(&path, &data);
            assert!(db.import_backup(&path).unwrap_err().contains("凭据"));
            assert!(!db.file().exists());
        }
    }
}

#[test]
fn invalid_pins_are_rejected_even_on_a_duplicate() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("in.json");
    let p = fixture(dir.path());
    for bad in [String::new(), "SHA256:bad".into(), format!("SHA256:{}=", "A".repeat(43)),
                format!("SHA256:{}B", "A".repeat(42))] {
        let mut data = json!({"version":1,"servers":[p,p]});
        data["servers"][1]["fingerprint"] = json!(bad);
        write_json(&path, &data);
        assert!(db.import_backup(&path).unwrap_err().contains("指纹"));
        assert!(!db.file().exists());
    }
}

#[test]
fn unsupported_versions_duplicate_fields_and_wrong_shapes_fail() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("in.json");
    for raw in [
        r#"{"servers":[]}"#, r#"{"version":0,"servers":[]}"#, r#"{"version":2,"servers":[]}"#,
        r#"{"version":"1","servers":[]}"#, r#"{"version":1,"version":1,"servers":[]}"#,
        r#"{"version":1,"servers":[[]]}"#, r#"[1,[]]"#, r#"{"version":1}"#, "{",
    ] {
        fs::write(&path, raw).unwrap();
        assert!(db.import_backup(&path).is_err());
        assert!(!db.file().exists());
    }
}

#[test]
fn size_limit_counts_bytes_including_whitespace() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("in.json");
    let mut bytes = br#"{"version":1,"servers":[]}"#.to_vec();
    bytes.resize(2 * 1024 * 1024, b' ');
    fs::write(&path, &bytes).unwrap();
    assert_eq!(db.import_backup(&path).unwrap(), ImportSummary { imported: 0, skipped: 0 });
    bytes.push(b' ');
    fs::write(&path, &bytes).unwrap();
    assert!(db.import_backup(&path).unwrap_err().contains("2 MiB"));
    assert!(!db.file().exists());
}

#[test]
fn skip_duplicates_but_regenerate_colliding_ids() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("in.json");
    let mut local = fixture(dir.path());
    local.id.clear();
    let local = db.save(local).unwrap();
    let duplicate = Profile { host: "EXAMPLE.COM".into(), name: "忽略".into(), ..local.clone() };
    let other_port = Profile { port: 2222, ..local.clone() };
    let other_user = Profile { id: "batch".into(), username: "qa".into(), ..local.clone() };
    let other_host = Profile { host: "192.0.2.44".into(), ..other_user.clone() };
    write_json(&path, &json!({"version":1,"servers":[duplicate,other_port,other_port,other_user,other_host]}));
    assert_eq!(db.import_backup(&path).unwrap(), ImportSummary { imported: 3, skipped: 2 });
    let rows = db.list().unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0], local);
    assert_ne!(rows[1].id, local.id);
    assert_eq!(rows[2].id, "batch");
    assert_ne!(rows[3].id, "batch");
    let original = fs::read(db.file()).unwrap();
    assert_eq!(db.import_backup(&path).unwrap(), ImportSummary { imported: 0, skipped: 5 });
    assert_eq!(fs::read(db.file()).unwrap(), original);
}

#[test]
fn bad_second_row_leaves_existing_file_byte_identical() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("in.json");
    let p = fixture(dir.path());
    write_json(&db.file(), &json!([p]));
    let before = fs::read(db.file()).unwrap();
    let new = Profile { host: "192.0.2.15".into(), ..p.clone() };
    for (field, value) in [
        ("name", json!("")), ("host", json!("bad host")), ("port", json!(0)),
        ("username", json!("bad user")), ("auth", json!("password")),
        ("keyPath", json!("relative")), ("fingerprint", json!("bad")), ("password", Value::Null),
    ] {
        let mut data = json!({"version":1,"servers":[new,p]});
        data["servers"][1][field] = value;
        write_json(&path, &data);
        assert!(db.import_backup(&path).is_err(), "{field}");
        assert_eq!(fs::read(db.file()).unwrap(), before);
    }
}

#[test]
fn export_does_not_clobber_existing_files_or_initialize_the_store() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    assert!(db.export_backup(&db.file()).is_err());
    assert!(!db.file().exists());
    let path = dir.path().join("existing.json");
    fs::write(&path, b"existing").unwrap();
    assert!(db.export_backup(&path).is_err());
    assert_eq!(fs::read(path).unwrap(), b"existing");
}

#[test]
fn old_servers_and_v1_backups_default_to_empty_group_and_tags() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().join("old"));
    fs::create_dir_all(&db.0).unwrap();
    let mut legacy = json!(fixture(dir.path()));
    legacy.as_object_mut().unwrap().remove("group");
    legacy.as_object_mut().unwrap().remove("tags");
    legacy.as_object_mut().unwrap().remove("jumpProfileId");
    write_json(&db.file(), &json!([legacy]));
    let before = fs::read(db.file()).unwrap();
    let mut expected = db.get("example").unwrap();
    assert!(expected.group.is_empty() && expected.tags.is_empty());
    assert!(expected.jump_profile_id.is_none());
    expected.authorize().unwrap();
    assert_eq!(fs::read(db.file()).unwrap(), before);

    let backup = dir.path().join("v1.json");
    write_json(&backup, &json!({"version":1,"servers":[legacy]}));
    let target = Store(dir.path().join("target"));
    assert_eq!(target.import_backup(&backup).unwrap().imported, 1);
    expected.mcp = false;
    assert_eq!(target.list().unwrap(), [expected]);
}

#[test]
fn group_and_tags_survive_save_export_and_import_in_first_seen_order() {
    let dir = tempdir().unwrap();
    let source = Store(dir.path().join("source"));
    let path = dir.path().join("v1.json");
    let mut row = fixture(dir.path());
    row.id.clear();
    row.group = "　生产 环境  ".into();
    row.tags = ["  Web", "Web ", "  ", "web", "  华东  ", "Web"]
        .map(String::from).to_vec();
    let mut saved = source.save(row).unwrap();
    assert_eq!(saved.group, "生产 环境");
    assert_eq!(saved.tags, ["Web", "web", "华东"]);
    assert_eq!(source.get(&saved.id).unwrap(), saved);
    source.export_backup(&path).unwrap();
    let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(data["version"], 1);
    assert_eq!(data["servers"][0]["group"], saved.group);
    assert_eq!(data["servers"][0]["tags"], json!(saved.tags));
    data["servers"][0]["group"] = json!("  生产 环境  ");
    data["servers"][0]["tags"] = json!(["Web", " Web ", "web", "华东 "]);
    write_json(&path, &data);
    let target = Store(dir.path().join("target"));
    target.import_backup(&path).unwrap();
    saved.mcp = false;
    let persisted: Value = serde_json::from_slice(&fs::read(target.file()).unwrap()).unwrap();
    assert_eq!(persisted[0], json!(saved));
    assert_eq!(target.list().unwrap(), [saved]);
}

#[test]
fn editing_only_group_and_tags_keeps_pin_and_mcp_access() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut row = fixture(dir.path());
    let pin = row.fingerprint.take().unwrap();
    row.id.clear();
    let mut shared = db.pin(&db.save(row).unwrap(), &pin).unwrap();
    shared.authorize().unwrap();
    shared.group = "预发布".into();
    shared.tags = vec!["QA".into()];
    let saved = db.save(shared.clone()).unwrap();
    assert_eq!(saved, shared);
    assert_eq!(saved.fingerprint.as_deref(), Some(pin.as_str()));
    db.get(&saved.id).unwrap().authorize().unwrap();
    shared.group = "  ".into();
    shared.tags.clear();
    let cleared = db.save(shared).unwrap();
    assert!(cleared.group.is_empty() && cleared.tags.is_empty());
    cleared.authorize().unwrap();
}

#[test]
fn invalid_group_or_tags_reject_save_and_whole_import_even_on_duplicate() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("v1.json");
    let mut row = fixture(dir.path());
    row.id.clear();
    row.group = "g".repeat(64);
    row.tags = (0..16).map(|n| format!("{n:032}")).collect();
    let saved = db.save(row).unwrap();
    assert_eq!(saved.tags.len(), 16);
    let before = fs::read(db.file()).unwrap();
    let good = Profile { host: "other.invalid".into(), ..fixture(dir.path()) };
    for (field, bad) in [
        ("group", json!("组".repeat(22))),
        ("group", json!("\t研发")),
        ("tags", json!(["签".repeat(11)])),
        ("tags", json!(vec!["one";17])),
        ("tags", json!(["x\n"])),
        ("tags", json!(["\u{1b}x"])),
        ("tags", json!(["a\u{2028}b"])),
        ("tags", json!(["a,b"])),
    ] {
        let mut invalid = json!(saved);
        invalid[field] = bad;
        let profile: Profile = serde_json::from_value(invalid.clone()).unwrap();
        assert!(db.save(profile).is_err());
        assert_eq!(fs::read(db.file()).unwrap(), before);
        write_json(&path, &json!({"version":1,"servers":[good,invalid]}));
        let error = db.import_backup(&path).unwrap_err();
        assert!(error.contains("第 2 条连接校验失败"));
        assert_eq!(fs::read(db.file()).unwrap(), before);
        let empty = Store(dir.path().join("empty"));
        assert!(empty.import_backup(&path).is_err());
        assert!(!empty.file().exists());
    }
}

#[test]
fn local_metadata_is_normalized_on_read_and_invalid_types_are_preserved_on_disk() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("v1.json");
    let mut row = json!(fixture(dir.path()));
    row["group"] = json!("  运维 ");
    row["tags"] = json!([" X", "X", "x "]);
    write_json(&db.file(), &json!([row]));
    let loaded = db.get("example").unwrap();
    assert_eq!(loaded.group, "运维");
    assert_eq!(loaded.tags, ["X", "x"]);
    for (key, bad) in [("tags", json!("x")), ("tags", json!([1])), ("group", Value::Null)] {
        let mut invalid = row.clone();
        invalid[key] = bad;
        write_json(&db.file(), &json!([invalid]));
        let bytes = fs::read(db.file()).unwrap();
        assert!(db.list().is_err());
        assert!(db.delete("example").is_err());
        assert_eq!(fs::read(db.file()).unwrap(), bytes);
        write_json(&path, &json!({"version":1,"servers":[invalid]}));
        let target = Store(dir.path().join("target"));
        assert!(target.import_backup(&path).is_err());
        assert!(!target.file().exists());
    }
}

use ops_ssh::{Auth, ForwardKind, ForwardRule, Profile, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;
use uuid::Uuid;

fn rule(db: &Store, name: &str) -> ForwardRule {
    let owner = db.save(Profile {
        id: String::new(), name: name.into(), host: format!("{name}.invalid"), port: 22,
        auth: Auth::Password, username: "demo".into(), fingerprint: None, key_path: None,
        mcp: false, group: String::new(), tags: vec![], jump_profile_id: None,
        favorite: false, last_used_at: None,
    }).unwrap();
    ForwardRule {
        id: String::new(), profile_id: owner.id, name: "测试服务".into(),
        kind: ForwardKind::Local, local_host: "127.0.0.1".into(), local_port: 18080,
        remote_port: None, target_host: Some("service.invalid".into()), target_port: Some(8080),
    }
}

#[test]
fn rules_round_trip_without_entering_v1_backups() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("forwards.json");
    assert!(db.list_forwards().unwrap().is_empty());
    assert!(db.export_backup(&path).is_err());
    assert!(!path.exists());
    let draft = rule(&db, "first");
    let servers = fs::read(db.file()).unwrap();
    let saved = db.save_forward(draft).unwrap();
    assert!(Uuid::parse_str(&saved.id).is_ok());
    let reopened = Store(dir.path().into());
    assert_eq!(reopened.list_forwards().unwrap(), [saved.clone()]);
    let updated = reopened.save_forward(ForwardRule {
        name: "本机服务".into(), target_host: Some("::1".into()), ..saved.clone()
    }).unwrap();
    assert_eq!(saved.id, updated.id);
    let backup = dir.path().join("backup.json");
    db.export_backup(&backup).unwrap();
    let value: Value = serde_json::from_slice(&fs::read(&backup).unwrap()).unwrap();
    assert_eq!(value, json!({"version":1, "servers":db.list().unwrap()}));
    db.import_backup(&backup).unwrap();
    assert_eq!(db.list_forwards().unwrap(), [updated]);
    db.delete_forward(&saved.id).unwrap();
    assert!(db.delete_forward(&saved.id).is_err());
    assert!(db.save_forward(saved).is_err());
    assert!(reopened.list_forwards().unwrap().is_empty());
    assert_eq!(fs::read(db.file()).unwrap(), servers);
}

#[test]
fn only_explicit_loopback_hosts_and_valid_ports_are_accepted() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut r = rule(&db, "first");
    for host in ["0.0.0.0", "::", "*", "192.0.2.1", "127.0.0.2", "localhost.", " ::1", ""] {
        r.local_host = host.into();
        assert!(db.save_forward(r.clone()).unwrap_err().contains("回环"));
    }
    for host in ["127.0.0.1", "localhost", "::1"] {
        r.local_host = host.into();
        for (local_port, target_port) in [(1, 65535), (65535, 1)] {
            r = db.save_forward(ForwardRule { local_port, target_port: Some(target_port), ..r }).unwrap();
        }
    }
    for key in ["localPort", "targetPort"] {
        for invalid in [json!(-1), json!(65536), json!(1.5), json!("80")] {
            let mut value = json!(r);
            value[key] = invalid;
            assert!(serde_json::from_value::<ForwardRule>(value).is_err());
        }
    }
    for invalid in [
        ForwardRule { local_port: 0, ..r.clone() },
        ForwardRule { target_port: Some(0), ..r.clone() },
        ForwardRule { target_host: Some("a\0b".into()), ..r.clone() },
        ForwardRule { target_host: Some("https://demo.invalid".into()), ..r.clone() },
        ForwardRule { name: " ".into(), ..r.clone() },
    ] {
        assert!(db.save_forward(invalid).is_err());
    }
    assert_eq!(db.list_forwards().unwrap(), [r]);
}

#[test]
fn endpoint_collisions_include_localhost_across_profiles_and_edits() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let first = db.save_forward(rule(&db, "first")).unwrap();
    let mut other = rule(&db, "second");
    assert!(db.save_forward(other.clone()).unwrap_err().contains("监听地址"));
    other.local_host = "localhost".into();
    assert!(db.save_forward(other.clone()).is_err());
    other.local_host = "::1".into();
    let second = db.save_forward(other).unwrap();
    assert!(db.save_forward(ForwardRule { local_host: "localhost".into(), ..second.clone() }).is_err());
    assert_eq!(db.list_forwards().unwrap(), [first, second]);
}

#[test]
fn owner_must_exist_and_deletion_lists_all_references() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let draft = rule(&db, "first");
    assert!(db.save_forward(ForwardRule { profile_id: "missing".into(), ..draft.clone() }).is_err());
    let first = db.save_forward(draft.clone()).unwrap();
    let second = db.save_forward(ForwardRule {
        name: "数据库".into(), local_port: 15432, ..draft
    }).unwrap();
    let before = fs::read(db.file()).unwrap();
    let err = db.delete(&first.profile_id).unwrap_err();
    assert!(err.contains(&first.name) && err.contains(&second.name));
    assert_eq!(fs::read(db.file()).unwrap(), before);
    db.delete_forward(&first.id).unwrap();
    db.delete_forward(&second.id).unwrap();
    db.delete(&first.profile_id).unwrap();
}

#[test]
fn malformed_or_invalid_rules_block_writes_and_owner_deletion() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let draft = rule(&db, "first");
    let saved = db.save_forward(draft.clone()).unwrap();
    let path = dir.path().join("forwards.json");
    let mut cases = vec![
        b"[{".to_vec(), b"[[]]".to_vec(), vec![b' '; 2 * 1024 * 1024 + 1],
        json!([saved, saved]).to_string().into_bytes(),
        json!([saved, ForwardRule { id: Uuid::new_v4().to_string(), ..saved.clone() }]).to_string().into_bytes(),
        json!([saved]).to_string().replace("\"name\":", "\"name\":\"x\",\"name\":").into_bytes(),
    ];
    for (key, value) in [
        ("localHost", json!("0.0.0.0")), ("targetPort", json!(0)), ("unknown", json!(true)),
        ("profileId", json!("missing")), ("id", json!("invalid")),
    ] {
        let mut data = json!([saved]);
        data[0][key] = value;
        cases.push(data.to_string().into_bytes());
    }
    for bytes in cases {
        fs::write(&path, &bytes).unwrap();
        assert!(db.list_forwards().is_err());
        assert!(db.save_forward(draft.clone()).is_err());
        assert!(db.delete_forward(&saved.id).is_err());
        assert!(db.delete(&saved.profile_id).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}

#[test]
fn legacy_without_type_defaults_to_local_and_dynamic_omits_target() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let saved = db.save_forward(rule(&db, "legacy")).unwrap();
    let path = dir.path().join("forwards.json");
    let mut old = json!([saved]);
    old[0].as_object_mut().unwrap().remove("type");
    std::fs::write(&path, old.to_string()).unwrap();
    assert_eq!(db.list_forwards().unwrap(), [saved.clone()]);
    let dynamic = db.save_forward(ForwardRule {
        kind: ForwardKind::Dynamic, target_host: None, target_port: None, ..saved.clone()
    }).unwrap();
    let file: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(file[0]["type"], "dynamic");
    assert!(file[0].get("targetHost").is_none() && file[0].get("targetPort").is_none());
    assert_eq!(db.list_forwards().unwrap(), [dynamic.clone()]);
    let backup = dir.path().join("backup.json");
    db.export_backup(&backup).unwrap();
    let exported: Value = serde_json::from_slice(&fs::read(backup).unwrap()).unwrap();
    assert_eq!(exported, json!({"version":1, "servers":db.list().unwrap()}));
    let restored = db.save_forward(saved.clone()).unwrap();
    assert_eq!(restored, saved);
    assert_eq!(json!(restored)["type"], "local");
}

#[test]
fn dynamic_shares_endpoint_and_reference_guards_and_rejects_invalid_schema() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let local = db.save_forward(rule(&db, "first")).unwrap();
    let mut draft = ForwardRule {
        kind: ForwardKind::Dynamic, name: "动态代理".into(), target_host: None, target_port: None,
        local_host: "localhost".into(), ..rule(&db, "second")
    };
    assert!(db.save_forward(draft.clone()).unwrap_err().contains("监听地址"));
    draft.local_port = 1080;
    for invalid in [
        ForwardRule { local_port: 0, ..draft.clone() },
        ForwardRule { local_host: "0.0.0.0".into(), ..draft.clone() },
        ForwardRule { local_host: "::".into(), ..draft.clone() },
        ForwardRule { target_host: Some("unused.invalid".into()), ..draft.clone() },
        ForwardRule { target_port: Some(0), ..draft.clone() },
        ForwardRule { kind: ForwardKind::Local, ..draft.clone() },
    ] {
        assert!(db.save_forward(invalid).is_err());
    }
    let saved = db.save_forward(draft).unwrap();
    assert!(db.delete(&saved.profile_id).unwrap_err().contains(&saved.name));
    let path = dir.path().join("forwards.json");
    for (key, value) in [("type",json!("unknown")), ("type",json!("local")),
                         ("localHost",json!("0.0.0.0")), ("localPort",json!(65536))] {
        let mut contents = json!([local, saved]);
        contents[1][key] = value;
        let bytes = contents.to_string().into_bytes();
        fs::write(&path, &bytes).unwrap();
        assert!(db.list_forwards().is_err());
        assert!(db.delete_forward(&local.id).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}

fn remote(db: &Store, name: &str) -> ForwardRule {
    ForwardRule {
        kind: ForwardKind::Remote, name: "远程预览".into(), local_host: "localhost".into(),
        local_port: 8080, remote_port: Some(18080), target_host: None, target_port: None,
        ..rule(db, name)
    }
}

#[test]
fn remote_round_trips_with_legacy_local_and_dynamic_outside_backups() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("forwards.json");
    let draft = remote(&db, "demo");
    let local = db.save_forward(ForwardRule {
        kind: ForwardKind::Local, remote_port: None, local_port: 18080,
        target_host: Some("service.invalid".into()), target_port: Some(80), ..draft.clone()
    }).unwrap();
    let dynamic = db.save_forward(ForwardRule {
        kind: ForwardKind::Dynamic, remote_port: None, ..draft.clone()
    }).unwrap();
    let mut old = json!([local, dynamic]);
    old[0].as_object_mut().unwrap().remove("type");
    assert!(old.as_array().unwrap().iter().all(|r| r.get("remotePort").is_none()));
    fs::write(&path, old.to_string()).unwrap();
    let saved = db.save_forward(draft).unwrap();
    let rows: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(rows[0], json!(local));
    assert_eq!(rows[1], old[1]);
    assert_eq!(rows[2], json!({
        "id": saved.id, "name": "远程预览", "profileId": saved.profile_id, "type": "remote",
        "remotePort": 18080, "localHost": "localhost", "localPort": 8080
    }));
    assert_eq!(Store(dir.path().into()).list_forwards().unwrap(), [local, dynamic, saved]);
    let backup = dir.path().join("backup.json");
    db.export_backup(&backup).unwrap();
    let data: Value = serde_json::from_slice(&fs::read(backup).unwrap()).unwrap();
    assert_eq!(data, json!({"version":1, "servers":db.list().unwrap()}));
}

#[test]
fn remote_allows_only_exact_loopback_targets_and_valid_ports() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut draft = remote(&db, "demo");
    for host in ["", "0.0.0.0", "::", "192.168.0.9", "127.0.0.2", "127.1", "[::1]",
                 "::ffff:127.0.0.1", "localhost.", "localhost.invalid", " localhost", "LOCALHOST"] {
        let err = db.save_forward(ForwardRule { local_host: host.into(), ..draft.clone() }).unwrap_err();
        assert!(err.contains("回环") && err.contains("局域网"));
    }
    for invalid in [
        ForwardRule { local_port: 0, ..draft.clone() },
        ForwardRule { remote_port: None, ..draft.clone() },
        ForwardRule { remote_port: Some(0), ..draft.clone() },
        ForwardRule { target_host: Some("localhost".into()), ..draft.clone() },
        ForwardRule { target_port: Some(80), ..draft.clone() },
        ForwardRule { kind: ForwardKind::Dynamic, ..draft.clone() },
        ForwardRule { kind: ForwardKind::Local, target_host: Some("service.invalid".into()),
                      target_port: Some(80), ..draft.clone() },
    ] {
        assert!(db.save_forward(invalid).is_err());
    }
    for field in ["localPort", "remotePort"] {
        for n in [json!(-1), json!(65536), json!(1.5), json!("22")] {
            let mut bad = json!(draft);
            bad[field] = n;
            assert!(serde_json::from_value::<ForwardRule>(bad).is_err());
        }
    }
    assert!(db.list_forwards().unwrap().is_empty());
    for host in ["127.0.0.1", "::1", "localhost"] {
        for (local_port, port) in [(1, 65535), (65535, 1)] {
            draft = db.save_forward(ForwardRule {
                local_host: host.into(), local_port, remote_port: Some(port), ..draft
            }).unwrap();
        }
    }
    assert_eq!(db.list_forwards().unwrap(), [draft]);
}

#[test]
fn remote_port_conflicts_are_scoped_to_owner_including_edits() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let draft = remote(&db, "first");
    let first = db.save_forward(draft.clone()).unwrap();
    let other = db.save_forward(remote(&db, "second")).unwrap();
    let mut duplicate = ForwardRule {
        local_host: "::1".into(), local_port: 8888, name: "另一个目标".into(), ..draft
    };
    assert!(db.save_forward(duplicate.clone()).unwrap_err().contains("服务器监听端口"));
    duplicate.remote_port = Some(18081);
    let third = db.save_forward(duplicate).unwrap();
    assert!(db.save_forward(ForwardRule { remote_port: first.remote_port, ..third.clone() }).is_err());
    let error = db.delete(&first.profile_id).unwrap_err();
    assert!(error.contains(&first.name) && error.contains(&third.name));
    assert_eq!(db.list_forwards().unwrap(), [first.clone(), other.clone(), third.clone()]);
    db.delete_forward(&first.id).unwrap();
    db.delete_forward(&third.id).unwrap();
    db.delete(&first.profile_id).unwrap();
    assert_eq!(db.list_forwards().unwrap(), [other]);
}

#[test]
fn damaged_remote_rules_block_changes_and_preserve_original_file() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("forwards.json");
    let saved = db.save_forward(remote(&db, "demo")).unwrap();
    let mut cases = vec![json!([saved, ForwardRule {
        id: Uuid::new_v4().to_string(), local_port: 9999, ..saved.clone()
    }])];
    for (field, bad) in [
        ("remoteHost", json!("0.0.0.0")), ("remotePort", json!(0)), ("remotePort", json!(65536)),
        ("localHost", json!("192.168.1.2")), ("localPort", json!(0)), ("profileId", json!("missing")),
        ("targetHost", json!("example.invalid")), ("targetPort", json!(22)),
    ] {
        let mut data = json!([saved]);
        data[0][field] = bad;
        cases.push(data);
    }
    for case in cases {
        let bytes = case.to_string().into_bytes();
        fs::write(&path, &bytes).unwrap();
        assert!(db.list_forwards().is_err());
        assert!(db.save_forward(saved.clone()).is_err());
        assert!(db.delete_forward(&saved.id).is_err());
        assert!(db.delete(&saved.profile_id).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}

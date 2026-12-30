//! Configuration only. No SSH, network, or key file access.
use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
use ops_ssh::{FingerprintTarget, Profile, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

fn pin(byte: u8) -> String {
    format!("SHA256:{}", STANDARD_NO_PAD.encode([byte; 32]))
}

fn row(db: &Store, id: &str, jump: Option<&str>) -> Profile {
    serde_json::from_value(json!({
        "id":id, "name":format!("节点-{id}"), "host":format!("{id}.invalid"), "port":2222,
        "username":"fixture-user", "auth":"key", "keyPath":db.0.join("unused-key"),
        "group":"测试", "tags":["演示"], "jumpProfileId":jump, "mcp":true,
        "fingerprint":pin(0)
    })).unwrap()
}

fn write(db: &Store, rows: &[Profile]) {
    fs::write(db.file(), serde_json::to_vec(rows).unwrap()).unwrap();
}

fn target(db: &Store, id: &str) -> FingerprintTarget {
    FingerprintTarget::from(&db.get(id).unwrap())
}

#[test]
fn manual_input_accepts_standard_base64_with_one_optional_pad_and_saves_canonical_text() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut original = row(&db, "host", None);
    original.fingerprint = None;
    for byte in [0, 1, 0xfb, 0xff] {
        for suffix in ["", "="] {
            write(&db, &[original.clone()]);
            let saved = db.import_fingerprint(&target(&db, "host"), &(pin(byte) + suffix)).unwrap();
            let mut expected = original.clone();
            expected.fingerprint = Some(pin(byte));
            expected.mcp = false;
            assert_eq!(db.list().unwrap(), saved);
            assert_eq!(saved, [expected]);
            db.route("host").unwrap().require_pins().unwrap();
            assert!(db.shared_profiles().unwrap().is_empty());
        }
    }
}

#[test]
fn bad_prefix_alphabet_padding_length_or_tail_bits_never_touch_disk() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut host = row(&db, "host", None);
    host.fingerprint = None;
    write(&db, &[host]);
    let before = fs::read(db.file()).unwrap();
    let expected = target(&db, "host");
    let good = pin(0);
    for invalid in [
        String::new(), good[7..].to_owned(), good.to_lowercase(), good.replace("SHA256:", "MD5:"),
        format!(" {good}"), format!("{good}\n"), format!("{good} "), format!("{good}=="),
        format!("SHA256:{}B", "A".repeat(42)), format!("SHA256:{}B=", "A".repeat(42)),
        format!("SHA256:{}", STANDARD_NO_PAD.encode([0; 31])),
        format!("SHA256:{}", STANDARD_NO_PAD.encode([0; 33])),
        format!("SHA256:{}==", "A".repeat(42)), format!("SHA256:{}", "A".repeat(10000)),
        format!("SHA256:{}=A", "A".repeat(41)), format!("SHA256:{}!", "A".repeat(42)),
        format!("SHA256:-{}", "A".repeat(42)), format!("SHA256:_{}", "A".repeat(42)),
        format!("SHA256:中{}", "A".repeat(40)),
    ] {
        let error = db.import_fingerprint(&expected, &invalid).unwrap_err();
        assert!(error.contains("指纹格式错误"));
        assert_eq!(fs::read(db.file()).unwrap(), before);
    }
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn matching_pin_is_a_noop_even_when_padded_and_different_pin_requires_reset() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let host = row(&db, "host", None);
    write(&db, &[host.clone()]);
    let before = fs::read(db.file()).unwrap();
    let expected = target(&db, "host");
    for input in [pin(0), pin(0) + "="] {
        assert_eq!(db.import_fingerprint(&expected, &input).unwrap(), [host.clone()]);
        assert_eq!(fs::read(db.file()).unwrap(), before);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    assert!(db.import_fingerprint(&expected, &pin(1)).unwrap_err().contains("重置"));
    assert_eq!(fs::read(db.file()).unwrap(), before);
    db.get("host").unwrap().authorize().unwrap();
}

#[test]
fn reset_revokes_dependent_grants_and_repin_does_not_restore_them() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let entry = row(&db, "entry", None);
    let middle = row(&db, "middle", Some("entry"));
    let end = row(&db, "end", Some("middle"));
    let other = row(&db, "other", None);
    write(&db, &[entry, middle, end, other.clone()]);
    assert_eq!(db.shared_profiles().unwrap().len(), 4);
    let saved = db.reset_fingerprint(&target(&db, "entry")).unwrap();
    assert_eq!(db.list().unwrap(), saved);
    assert!(saved[0].fingerprint.is_none());
    assert!(saved[..3].iter().all(|p| !p.mcp));
    assert!(saved[1..].iter().all(|p| p.fingerprint == Some(pin(0))));
    assert_eq!(db.shared_profiles().unwrap(), [other.clone()]);
    let route = db.route("end").unwrap();
    assert!(route.require_pins().unwrap_err().contains("第 1 跳"));
    assert!(route.confirmed(pin(1)).is_err());
    assert!(route.authorize().is_err());
    db.import_fingerprint(&target(&db, "entry"), &pin(1)).unwrap();
    db.route("end").unwrap().require_pins().unwrap();
    assert_eq!(db.shared_profiles().unwrap(), [other]);
}

#[test]
fn independent_import_on_a_jump_route_revokes_preexisting_opt_ins() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let entry = row(&db, "entry", None);
    let mut middle = row(&db, "middle", Some("entry"));
    middle.fingerprint = None;
    let end = row(&db, "end", Some("middle"));
    write(&db, &[entry.clone(), middle.clone(), end]);
    assert!(db.pin(&middle, &pin(1)).is_err());
    assert!(db.reset_fingerprint(&target(&db, "middle")).is_err());
    let saved = db.import_fingerprint(&target(&db, "middle"), &pin(1)).unwrap();
    assert_eq!(saved[1].jump_profile_id.as_deref(), Some("entry"));
    assert!(!saved[1].mcp && !saved[2].mcp);
    assert_eq!(db.shared_profiles().unwrap(), [entry]);
    db.route("end").unwrap().require_pins().unwrap();
}

#[test]
fn desktop_payload_checks_the_saved_pin_and_rejects_extra_fields() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let host = row(&db, "host", Some("entry"));
    write(&db, &[row(&db, "entry", None), host.clone()]);
    let mut request = json!({
        "id":host.id, "name":host.name, "host":host.host, "port":host.port,
        "username":host.username, "jumpProfileId":"entry", "fingerprint":null
    });
    let unpinned = serde_json::from_value(request.clone()).unwrap();
    assert!(db.import_fingerprint(&unpinned, &pin(1)).is_err());
    assert_eq!(db.get("host").unwrap(), host);
    request["fingerprint"] = json!(pin(0));
    let expected = serde_json::from_value(request.clone()).unwrap();
    request["keyPath"] = json!("unexpected");
    assert!(serde_json::from_value::<FingerprintTarget>(request).is_err());
    db.reset_fingerprint(&expected).unwrap();
    assert!(db.get("host").unwrap().fingerprint.is_none());
}

#[test]
fn confirmations_are_bound_to_address_and_old_pin() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut host = row(&db, "host", None);
    write(&db, &[host.clone()]);
    let old = target(&db, "host");
    host.fingerprint = Some(pin(3));
    write(&db, &[host.clone()]);
    assert!(db.reset_fingerprint(&old).unwrap_err().contains("变更"));
    assert_eq!(db.get("host").unwrap(), host);
    host.fingerprint = None;
    write(&db, &[host.clone()]);
    let old = target(&db, "host");
    host.port = 22;
    write(&db, &[host.clone()]);
    assert!(db.import_fingerprint(&old, &pin(1)).unwrap_err().contains("变更"));
    assert_eq!(db.get("host").unwrap(), host);
    fs::remove_file(db.file()).unwrap();
    assert!(db.import_fingerprint(&old, &pin(1)).is_err());
    assert!(!db.file().exists());
}

#[test]
fn audit_identifies_the_saved_connection_without_pins_raw_input_or_login_metadata() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    write(&db, &[row(&db, "host", None)]);
    db.reset_fingerprint(&target(&db, "host")).unwrap();
    db.import_fingerprint(&target(&db, "host"), &(pin(2) + "=")).unwrap();
    assert!(db.import_fingerprint(&target(&db, "host"), &pin(3)).is_err());
    let events = db.audit().read().unwrap().events;
    assert_eq!(events.len(), 3);
    for (event, (action, success)) in events.iter().zip([
        ("importFingerprint", false), ("importFingerprint", true), ("resetFingerprint", true),
    ]) {
        assert_eq!(event.source, "desktop");
        assert_eq!(event.category, "connection");
        assert_eq!(event.action, action);
        assert_eq!(event.success, success);
        assert_eq!(event.server_id.as_deref(), Some("host"));
        assert_eq!(event.server_name.as_deref(), Some("节点-host"));
    }
    let log = fs::read_to_string(dir.path().join("audit.jsonl")).unwrap();
    for excluded in ["SHA256:", &pin(0)[7..], &pin(2)[7..], &pin(3)[7..], "fixture-user", "unused-key", "host.invalid"] {
        assert!(!log.contains(excluded));
    }
}

#[test]
fn old_missing_fields_and_v1_backup_keep_their_existing_rules() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    fs::write(db.file(), json!([{
        "id":"legacy", "name":"旧配置", "host":"legacy.invalid", "port":22,
        "username":"demo", "auth":"password"
    }]).to_string()).unwrap();
    let old = db.get("legacy").unwrap();
    assert!(old.group.is_empty() && old.tags.is_empty() && old.fingerprint.is_none());
    assert!(old.jump_profile_id.is_none() && !old.mcp);
    db.import_fingerprint(&target(&db, "legacy"), &(pin(4) + "=")).unwrap();
    let backup = dir.path().join("v1.json");
    db.export_backup(&backup).unwrap();
    let mut data: Value = serde_json::from_slice(&fs::read(&backup).unwrap()).unwrap();
    assert_eq!(data["version"], 1);
    assert_eq!(data["servers"][0]["fingerprint"], pin(4));
    let copy = Store(dir.path().join("copy"));
    copy.import_backup(&backup).unwrap();
    assert_eq!(db.list().unwrap(), copy.list().unwrap());
    db.reset_fingerprint(&target(&db, "legacy")).unwrap();
    assert_eq!(db.list().unwrap(), [old]);
    assert_eq!(db.import_backup(&backup).unwrap().skipped, 1);
    assert!(db.get("legacy").unwrap().fingerprint.is_none());
    data["servers"][0]["fingerprint"] = json!(pin(4) + "=");
    fs::write(&backup, data.to_string()).unwrap();
    assert!(db.import_backup(&backup).is_err());
}

#[test]
fn damage_anywhere_blocks_manual_writes_and_preserves_original_bytes() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let first = row(&db, "first", None);
    let mut second = row(&db, "second", None);
    second.fingerprint = None;
    let reset = FingerprintTarget::from(&first);
    let import = FingerprintTarget::from(&second);
    let mut bad = row(&db, "bad", None);
    bad.fingerprint = Some(pin(0) + "=");
    for broken in [
        "[".to_owned(), json!([first, second, first]).to_string(),
        json!([first, second, bad]).to_string(),
        json!([first, second, row(&db, "bad", Some("missing"))]).to_string(),
        json!([first, second, {"id":"broken"}]).to_string(),
    ] {
        fs::write(db.file(), &broken).unwrap();
        assert!(db.reset_fingerprint(&reset).is_err());
        assert!(db.import_fingerprint(&import, &pin(1)).is_err());
        assert_eq!(fs::read_to_string(db.file()).unwrap(), broken);
    }
}

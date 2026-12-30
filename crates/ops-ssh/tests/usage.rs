use ops_ssh::{Profile, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

fn legacy(id: &str) -> Value {
    json!({
        "id":id, "name":id, "host":format!("{id}.invalid"), "port":22,
        "username":"demo", "auth":"password"
    })
}

fn pin() -> String { format!("SHA256:{}", "A".repeat(43)) }

fn write(db: &Store, data: Value) {
    fs::write(db.file(), data.to_string()).unwrap();
}

#[test]
fn old_file_defaults_and_local_state_survives_reopen_and_edit() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    write(&db, json!([legacy("one")]));
    let mut before = db.get("one").unwrap();
    assert!(!before.favorite && before.last_used_at.is_none());
    let pending = db.route("one").unwrap();
    db.set_favorite("one", true).unwrap();
    assert!(db.set_favorite("missing", true).is_err());
    let opened = db.record_terminal_open(&pending, &pin(), 1234).unwrap();
    assert!(opened.usage_warning.is_none());
    assert!(opened.profile.favorite);
    let reply = serde_json::to_value(&opened).unwrap();
    assert_eq!(reply["lastUsedAt"], 1234);
    assert_eq!(reply["fingerprint"], pin());
    assert!(reply.get("usageWarning").is_none());
    let reopened = Store(dir.path().into());
    assert_eq!(reopened.get("one").unwrap(), opened.profile);
    before.name = "新名称".into();
    before.last_used_at = Some(2222);
    let saved = reopened.save(before).unwrap();
    assert!(saved.favorite);
    assert_eq!(saved.last_used_at, Some(1234));
    assert_eq!(saved.fingerprint, Some(pin()));
    reopened.set_favorite("one", false).unwrap();
    let row = db.get("one").unwrap();
    assert!(!row.favorite);
    assert_eq!(row.last_used_at, Some(1234));
    let wire: Value = serde_json::from_slice(&fs::read(db.file()).unwrap()).unwrap();
    assert!(wire[0].get("favorite").is_none());
    assert_eq!(wire[0]["lastUsedAt"], 1234);
}

#[test]
fn ordinary_creation_cannot_seed_usage_or_pin() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut draft: Profile = serde_json::from_value(legacy("unused")).unwrap();
    draft.id.clear();
    draft.favorite = true;
    draft.last_used_at = Some(1);
    draft.fingerprint = Some(pin());
    let saved = db.save(draft).unwrap();
    assert!(!saved.favorite && saved.last_used_at.is_none() && saved.fingerprint.is_none());
}

#[test]
fn sorting_is_global_stable_and_does_not_reorder_the_file_or_shared_listing() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut rows = Vec::new();
    for (id, name, favorite, time) in [
        ("a","a",false,None), ("b","Z",false,Some(100)), ("c","z",true,None),
        ("d","bravo",true,Some(5)), ("e","Alpha",true,Some(5)), ("f","C",true,Some(7)),
        ("g","alpha",true,Some(5)), ("h","D",false,Some(0)),
    ] {
        let mut row = legacy(id);
        row["name"] = json!(name);
        row["favorite"] = json!(favorite);
        row["lastUsedAt"] = json!(time);
        row["auth"] = json!("key");
        row["keyPath"] = json!(dir.path().join("unused-key"));
        row["fingerprint"] = json!(pin());
        row["mcp"] = json!(true);
        rows.push(row);
    }
    write(&db, json!(rows));
    let ids = |profiles: Vec<Profile>| profiles.into_iter().map(|p| p.id).collect::<Vec<_>>();
    assert_eq!(ids(db.desktop_profiles().unwrap()), ["f","e","g","d","c","b","h","a"]);
    assert_eq!(ids(db.shared_profiles().unwrap()), ["a","b","c","d","e","f","g","h"]);
    db.set_favorite("b", true).unwrap();
    assert_eq!(db.desktop_profiles().unwrap()[0].id, "b");
    assert_eq!(ids(db.shared_profiles().unwrap()), ["a","b","c","d","e","f","g","h"]);
}

#[test]
fn only_terminal_target_is_updated_and_route_security_is_unchanged() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut gateway = legacy("gate");
    let mut target = legacy("app");
    target["jumpProfileId"] = json!("gate");
    write(&db, json!([gateway, target]));
    let route = db.route("app").unwrap();
    assert!(db.record_terminal_open(&route, &pin(), 1).is_err());
    assert!(db.get("app").unwrap().last_used_at.is_none());
    gateway["fingerprint"] = json!(pin());
    target["fingerprint"] = json!(pin());
    write(&db, json!([gateway, target]));
    let pending = db.route("app").unwrap();
    db.set_favorite("gate", true).unwrap();
    let current = db.route("app").unwrap();
    assert!(current.matches_profiles(pending.profiles()));
    assert!(!current.matches_profiles(&pending.profiles()[1..]));
    assert!(db.record_terminal_open(&pending, "SHA256:bad", 5).is_err());
    db.record_terminal_open(&pending, &pin(), 10).unwrap();
    db.record_terminal_open(&pending, &pin(), 20).unwrap();
    assert_eq!(db.get("app").unwrap().last_used_at, Some(20));
    let mut gate = db.get("gate").unwrap();
    assert!(gate.favorite && gate.last_used_at.is_none());
    gate.username = "changed".into();
    db.save(gate).unwrap();
    assert!(!db.route("app").unwrap().matches_profiles(pending.profiles()));
    assert!(db.record_terminal_open(&pending, &pin(), 30).is_err());
    assert_eq!(db.get("app").unwrap().last_used_at, Some(20));
}

#[test]
fn bad_or_stale_first_confirmation_does_not_set_time_or_trust() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    write(&db, json!([legacy("app")]));
    let route = db.route("app").unwrap();
    assert!(db.record_terminal_open(&route, "invalid", 1).is_err());
    let mut changed = db.get("app").unwrap();
    changed.host = "new.invalid".into();
    db.save(changed.clone()).unwrap();
    assert!(db.record_terminal_open(&route, &pin(), 2).is_err());
    assert_eq!(db.get("app").unwrap(), changed);
}

#[test]
fn v1_excludes_both_fields_preserves_duplicates_and_rejects_injection() {
    let dir = tempdir().unwrap();
    let source = Store(dir.path().into());
    let destination = Store(dir.path().join("copy"));
    let path = dir.path().join("backup.json");
    write(&source, json!([legacy("app")]));
    source.set_favorite("app", true).unwrap();
    let row = source.record_terminal_open(&source.route("app").unwrap(), &pin(), 123).unwrap().profile;
    source.export_backup(&path).unwrap();
    let mut backup: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(backup["version"], 1);
    let fields = backup["servers"][0].as_object().unwrap();
    assert_eq!(fields.len(), 12);
    assert!(!fields.contains_key("favorite") && !fields.contains_key("lastUsedAt"));
    assert_eq!(source.import_backup(&path).unwrap().skipped, 1);
    assert_eq!(source.get("app").unwrap(), row);
    destination.import_backup(&path).unwrap();
    let copied = destination.get("app").unwrap();
    assert!(!copied.favorite && copied.last_used_at.is_none());
    for (key, value) in [("favorite", json!(true)), ("lastUsedAt", json!(123))] {
        backup["servers"][0][key] = value;
        fs::write(&path, backup.to_string()).unwrap();
        assert!(source.import_backup(&path).is_err());
        assert_eq!(source.get("app").unwrap(), row);
        backup["servers"][0].as_object_mut().unwrap().remove(key);
    }
}

#[test]
fn deletion_removes_usage_even_if_an_old_backup_reuses_the_id() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("old.json");
    fs::write(&path, json!({"version":1,"servers":[legacy("app")]}).to_string()).unwrap();
    db.import_backup(&path).unwrap();
    db.set_favorite("app", true).unwrap();
    let route = db.route("app").unwrap();
    db.record_terminal_open(&route, &pin(), 5).unwrap();
    db.delete("app").unwrap();
    assert_eq!(fs::read_to_string(db.file()).unwrap(), "[]");
    assert!(db.record_terminal_open(&route, &pin(), 6).is_err());
    db.import_backup(&path).unwrap();
    let restored = db.get("app").unwrap();
    assert!(!restored.favorite && restored.last_used_at.is_none());
}

#[test]
fn invalid_metadata_is_never_overwritten() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    for (key, value) in [("favorite", json!("yes")), ("lastUsedAt", json!(-1)),
        ("lastUsedAt", json!(8_640_000_000_000_001_u64))] {
        let mut row = legacy("app");
        row[key] = value;
        let data = json!([row]);
        write(&db, data.clone());
        assert!(db.set_favorite("app", true).is_err());
        assert_eq!(fs::read_to_string(db.file()).unwrap(), data.to_string());
    }
}

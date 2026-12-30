//! Pure configuration and preflight tests. No SSH server or key file.
use ops_ssh::{Auth, ImportSummary, Profile, Remote, Store};
use serde_json::json;
use std::{fs, path::Path};
use tempfile::tempdir;

fn pin() -> String { format!("SHA256:{}", "A".repeat(43)) }

fn profile(root: &Path, id: &str, jump: Option<&str>) -> Profile {
    Profile {
        id: id.into(), name: id.into(), host: format!("{id}.invalid"), port: 22,
        group: String::new(), tags: Vec::new(), username: "test".into(),
        auth: Auth::Key, key_path: Some(root.join("unused").to_string_lossy().into_owned()),
        fingerprint: Some(pin()), jump_profile_id: jump.map(str::to_owned), mcp: false,
        favorite: false, last_used_at: None,
    }
}

fn chain(root: &Path) -> [Profile; 3] {
    [
        profile(root, "entry", None),
        profile(root, "middle", Some("entry")),
        Profile { mcp: true, ..profile(root, "target", Some("middle")) },
    ]
}

fn write(db: &Store, rows: &[Profile]) {
    fs::write(db.file(), serde_json::to_vec(rows).unwrap()).unwrap();
}

fn backup(path: &Path, rows: &[Profile]) {
    fs::write(path, json!({"version":1, "servers":rows}).to_string()).unwrap();
}

#[test]
fn save_resolves_in_connection_order_and_rejects_self_cycle_and_missing_parent() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut saved = Vec::new();
    let mut parent = None;
    for mut row in chain(dir.path()) {
        row.id.clear();
        row.jump_profile_id = parent;
        let p = db.save(row).unwrap();
        parent = Some(p.id.clone());
        saved.push(p);
    }
    assert_eq!(db.route(&saved[2].id).unwrap().profiles(), saved);
    let before = fs::read(db.file()).unwrap();
    for (id, expected) in [
        (saved[0].id.as_str(), "自身"), (&saved[2].id, "循环"), ("missing", "不存在"),
    ] {
        let mut edited = saved[0].clone();
        edited.jump_profile_id = Some(id.into());
        assert!(db.save(edited).unwrap_err().contains(expected));
        assert_eq!(fs::read(db.file()).unwrap(), before);
    }
}

#[test]
fn cannot_delete_a_jump_until_the_last_dependent_detaches() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let [entry, middle, mut target] = chain(dir.path());
    write(&db, &[entry, middle, target.clone()]);
    let before = fs::read(db.file()).unwrap();
    let error = db.delete("middle").unwrap_err();
    assert!(error.contains("target") && error.contains("解除引用"));
    assert_eq!(fs::read(db.file()).unwrap(), before);
    target.jump_profile_id = None;
    let detached = db.save(target).unwrap();
    assert!(!detached.mcp);
    assert_eq!(detached.fingerprint, Some(pin()));
    db.delete("middle").unwrap();
    db.delete("entry").unwrap();
    assert_eq!(db.list().unwrap(), [detached]);
}

#[test]
fn broken_local_graph_blocks_reads_and_writes_without_replacing_the_file() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    for parent in ["entry", "target", "missing"] {
        let mut rows = chain(dir.path());
        rows[0].jump_profile_id = Some(parent.into());
        write(&db, &rows);
        let before = fs::read(db.file()).unwrap();
        assert!(db.list().is_err());
        assert!(db.route("target").is_err());
        assert!(db.delete("target").is_err());
        assert!(db.shared_profiles().is_err());
        assert_eq!(fs::read(db.file()).unwrap(), before);
    }
}

#[test]
fn missing_or_invalid_pin_names_the_hop_and_cannot_be_supplied_by_ipc() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    for (i, label) in [(0, "第 1 跳"), (1, "第 2 跳"), (2, "目标主机")] {
        for bad in [None, Some("SHA256:bad".to_owned())] {
            let mut rows = chain(dir.path());
            rows[i].fingerprint = bad;
            write(&db, &rows);
            let route = db.route("target").unwrap();
            for error in [
                route.confirmed(pin()).unwrap_err(),
                Remote::inspect(&route).unwrap_err(),
                Remote::connect(&route, &Default::default()).err().unwrap(),
            ] {
                assert!(error.contains(label) && error.contains(&rows[i].name) && error.contains("SHA256"));
            }
            assert!(db.pin(&rows[2], &pin()).is_err());
        }
    }
    let mut direct = profile(dir.path(), "direct", None);
    direct.fingerprint = None;
    write(&db, &[direct]);
    let route = db.route("direct").unwrap();
    assert_eq!(route.confirmed(pin()).unwrap().target().fingerprint, Some(pin()));
    assert!(route.target().fingerprint.is_none());
}

#[test]
fn mcp_requires_every_hop_to_be_pinned_and_key_based_but_only_shares_the_target() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let valid = chain(dir.path());
    write(&db, &valid);
    db.route("target").unwrap().authorize().unwrap();
    assert!(valid[2].authorize().is_err()); // Target metadata alone cannot grant access.
    assert_eq!(db.shared_profiles().unwrap(), [valid[2].clone()]);
    for i in 0..3 {
        for issue in ["missing", "malformed", "password"] {
            let mut rows = valid.clone();
            match issue {
                "missing" => rows[i].fingerprint = None,
                "malformed" => rows[i].fingerprint = Some("SHA256:bad".into()),
                _ => {
                    rows[i].auth = Auth::Password;
                    rows[i].key_path = None;
                    rows[i].mcp = false;
                }
            }
            write(&db, &rows);
            let route = db.route("target").unwrap();
            assert!(route.authorize().is_err());
            assert!(db.shared_profiles().unwrap().is_empty());
            if issue == "password" { assert!(route.confirmed(pin()).is_ok()); }
        }
    }
}

#[test]
fn upstream_identity_change_revokes_descendants_but_renaming_does_not() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut rows = chain(dir.path());
    rows[1].mcp = true;
    write(&db, &rows);
    let mut entry = rows[0].clone();
    entry.name = "renamed".into();
    db.save(entry.clone()).unwrap();
    assert_eq!(db.shared_profiles().unwrap().len(), 2);
    entry.username = "another".into();
    db.save(entry).unwrap();
    assert!(db.list().unwrap().iter().all(|p| !p.mcp && p.fingerprint == Some(pin())));
}

#[test]
fn import_remaps_forward_links_after_collision_and_keeps_local_only_references() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("v1.json");
    let [entry, middle, target] = chain(dir.path());
    let collision = Profile { id: middle.id.clone(), mcp: true, ..profile(dir.path(), "local", None) };
    write(&db, &[entry.clone(), collision.clone()]);
    backup(&path, &[target, middle]);
    assert_eq!(db.import_backup(&path).unwrap(), ImportSummary { imported: 2, skipped: 0 });
    let route = db.route("target").unwrap();
    let hops = route.profiles();
    assert_eq!(hops[0], entry);
    assert_ne!(hops[1].id, "middle");
    assert_eq!(hops[1].name, "middle");
    assert_eq!(hops[1].jump_profile_id.as_deref(), Some("entry"));
    assert_eq!(hops[2].jump_profile_id.as_ref(), Some(&hops[1].id));
    assert!(hops.iter().all(|p| !p.mcp));
    assert_eq!(db.get("middle").unwrap(), collision);

    let out = dir.path().join("out.json");
    db.export_backup(&out).unwrap();
    let restored = Store(dir.path().join("restore"));
    restored.import_backup(&out).unwrap();
    assert_eq!(restored.route("target").unwrap(), route);
    assert!(restored.shared_profiles().unwrap().is_empty());
}

#[test]
fn import_follows_deduplicated_jump_aliases_across_the_batch_and_local_store() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("v1.json");
    let [entry, middle, target] = chain(dir.path());
    let local = Profile { id: "local".into(), ..entry.clone() };
    write(&db, &[local]);
    let first = Profile { id: "first".into(), ..middle.clone() };
    backup(&path, &[target, first, middle, entry]);
    assert_eq!(db.import_backup(&path).unwrap(), ImportSummary { imported: 2, skipped: 2 });
    let route = db.route("target").unwrap();
    let ids: Vec<_> = route.profiles().iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ids, ["local", "first", "target"]);
    let before = fs::read(db.file()).unwrap();
    assert_eq!(db.import_backup(&path).unwrap().skipped, 4);
    assert_eq!(fs::read(db.file()).unwrap(), before);
}

#[test]
fn rejected_imports_are_atomic_even_for_skipped_links_and_cycles_created_by_deduplication() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("v1.json");
    let [entry, middle, target] = chain(dir.path());
    let local = profile(dir.path(), "local", None);
    write(&db, &[local.clone()]);
    let before = fs::read(db.file()).unwrap();
    let bad_duplicate = Profile { jump_profile_id: Some("absent".into()), ..local };
    let cycle = Profile { jump_profile_id: Some("target".into()), ..entry.clone() };
    let self_ref = Profile { jump_profile_id: Some("middle".into()), ..middle.clone() };
    let collapsed = Profile { host: target.host.clone(), ..entry.clone() };
    let ambiguous = Profile { id: entry.id.clone(), ..profile(dir.path(), "other", None) };
    for batch in [
        vec![entry.clone(), target.clone()],
        vec![entry.clone(), bad_duplicate],
        vec![self_ref],
        vec![cycle, middle.clone(), target.clone()],
        vec![target, middle.clone(), collapsed],
        vec![entry, ambiguous, middle],
    ] {
        backup(&path, &batch);
        assert!(db.import_backup(&path).is_err());
        assert_eq!(fs::read(db.file()).unwrap(), before);
        let empty = Store(dir.path().join("empty"));
        assert!(empty.import_backup(&path).is_err());
        assert!(!empty.file().exists());
    }
}

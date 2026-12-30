use ops_ssh::{ssh_config::{Import, Preview}, Auth, ImportSummary, Profile, Store};
use std::{fs, path::Path};
use tempfile::{tempdir, TempDir};

struct Fixture {
    dir: TempDir,
    db: Store,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempdir().unwrap();
        let db = Store(dir.path().join("data"));
        Self { dir, db }
    }

    fn plan(&self, text: &str) -> (Import, Preview) {
        let file = self.dir.path().join("selected.conf");
        fs::write(&file, text).unwrap();
        let mut pending = Import::open(&self.db, &file, Some(self.dir.path())).unwrap();
        let preview = pending.preview(None, false).unwrap();
        (pending, preview)
    }

    fn saved(&self, name: &str, host: &str) -> Profile {
        let profile = self.db.save(Profile {
            name: name.into(), host: host.into(), id: String::new(),
            username: "operator".into(), port: 22, auth: Auth::Key, mcp: true,
            key_path: Some(self.dir.path().join("unused").to_string_lossy().into_owned()),
            group: "测试".into(), tags: vec!["原有".into()], fingerprint: None, jump_profile_id: None,
            favorite: false, last_used_at: None,
        }).unwrap();
        self.db.pin(&profile, &format!("SHA256:{}", "A".repeat(43))).unwrap()
    }
}

#[test]
fn quotes_comments_equals_case_aliases_and_path_reference_only() {
    let f = Fixture::new();
    let (mut pending, preview) = f.plan("\u{feff}# header\r\n\r\n  hOsT = web www site # note\r\n\
        hOSTnaME=\"web.invalid\" # comment\n uSer 'operator'\n pORT = 2222\n\
        IdentityFile \"~/never read/#not=a=comment\" # note\nUser second\nPort 3333");
    assert_eq!(preview.total, 1);
    let row = &preview.rows[0];
    assert_eq!((row.name.as_str(), row.host.as_str(), row.port), ("web", "web.invalid", 2222));
    assert_eq!(row.aliases, ["www", "site"]);
    assert_eq!(row.username, "operator");
    assert!(row.key && row.blocked.is_none());
    assert_eq!(row.warnings.len(), 2);
    assert!(!f.db.file().exists());
    assert!(!serde_json::to_string(&preview).unwrap().contains("never read"));
    fs::remove_file(f.dir.path().join("selected.conf")).unwrap();
    pending.confirm(&f.db, &preview.token).unwrap();
    let p = &f.db.list().unwrap()[0];
    assert_eq!(p.auth, Auth::Key);
    assert_eq!(Path::new(p.key_path.as_ref().unwrap()), f.dir.path().join("never read/#not=a=comment"));
    assert!(p.fingerprint.is_none() && !p.mcp && p.group.is_empty() && p.tags.is_empty());
    assert!(f.db.route(&p.id).unwrap().require_pins().is_err());
}

#[test]
fn include_patterns_negations_and_match_do_not_create_or_leak_settings() {
    let f = Fixture::new();
    fs::write(f.dir.path().join("include.conf"), "Host unwanted").unwrap();
    let (mut pending, preview) = f.plan("Include include.conf\nHost *\nUser unwanted\nHost st?ging\n\
        Host !blocked\nHost app\nInclude missing.conf\nMatch all\nUser ignored\nHost beta\nUser demo");
    assert_eq!(preview.total, 5);
    assert_eq!(preview.rows.len(), 2);
    assert_eq!(preview.warnings.iter().filter(|w| w.contains("Include")).count(), 2);
    assert_eq!(preview.warnings.iter().filter(|w| w.contains("通配")).count(), 2);
    assert!(preview.warnings.iter().any(|w| w.contains("否定")));
    assert!(preview.warnings.iter().any(|w| w.contains("Match")));
    assert!(preview.rows[0].username.is_empty());
    assert_eq!(pending.confirm(&f.db, &preview.token).unwrap(), ImportSummary { imported: 2, skipped: 3 });
}

#[test]
fn missing_fields_use_draft_defaults_and_never_authorize_or_start_login() {
    let f = Fixture::new();
    let (mut pending, preview) = f.plan("Host draft\nHost app\n User demo\nProxyJump draft");
    assert!(preview.rows[0].warnings.join("").contains("补填"));
    pending.confirm(&f.db, &preview.token).unwrap();
    let rows = f.db.list().unwrap();
    let mut draft = rows[0].clone();
    assert_eq!(draft.host, "draft");
    assert_eq!(draft.port, 22);
    assert_eq!(draft.auth, Auth::Password);
    assert!(draft.username.is_empty() && draft.key_path.is_none());
    for p in &rows {
        let route = f.db.route(&p.id).unwrap();
        assert!(route.require_pins().unwrap_err().contains("用户名"));
        assert!(route.authorize().is_err());
    }
    assert!(f.db.save(draft.clone()).is_err());
    let backup = f.dir.path().join("v1.json");
    f.db.export_backup(&backup).unwrap();
    let restored = Store(f.dir.path().join("restored"));
    restored.import_backup(&backup).unwrap();
    assert_eq!(restored.list().unwrap(), rows);
    draft.username = "filled".into();
    let saved = f.db.save(draft).unwrap();
    assert!(f.db.route(&saved.id).unwrap().require_pins().unwrap_err().contains("指纹"));
}

#[test]
fn invalid_ports_malformed_lines_and_unsafe_destinations_have_line_reasons() {
    let f = Fixture::new();
    let (mut pending, preview) = f.plan("Host bad\nPort 0\nHost bad2\nPort 65536\nHost bad3\nPort +22\n\
        Host ok\n=bad\nUser \"missing\nUser alice\nHost\nPort 99\nHost bad4\nHostName bad/host\n\
        Host bad5\nIdentityFile relative\nHost final\nPort 65535\nUser demo");
    let warnings = serde_json::to_string(&preview).unwrap();
    for n in [2, 4, 6, 8, 9, 11, 14, 16] {
        assert!(warnings.contains(&format!("第 {n} 行")), "missing line {n}");
    }
    assert!(warnings.contains("引号未闭合") && warnings.contains("端口无效"));
    assert_eq!(pending.confirm(&f.db, &preview.token).unwrap(), ImportSummary { imported: 2, skipped: 6 });
    let rows = f.db.list().unwrap();
    assert_eq!(rows[0].username, "alice");
    assert_eq!(rows[0].port, 22);
    assert_eq!(rows[1].port, 65535);
}

#[test]
fn proxyjump_resolves_saved_forward_and_secondary_aliases_and_checks_overrides() {
    let f = Fixture::new();
    let first = f.saved("edge", "edge.invalid");
    let (mut pending, preview) = f.plan("Host target\nUser demo\nProxyJump ops@GATE:2200\n\
        Host bastion gate\nUser ops\nPort 2200\nProxyJump Edge\nHost direct\nProxyJump none");
    assert_eq!(preview.rows[0].jump.as_deref(), Some("bastion（本批）"));
    assert_eq!(preview.rows[1].jump.as_deref(), Some("edge（已有）"));
    pending.confirm(&f.db, &preview.token).unwrap();
    let rows = f.db.list().unwrap();
    assert_eq!(rows[0], first);
    assert_eq!(rows[1].jump_profile_id.as_ref(), Some(&rows[2].id));
    assert_eq!(rows[2].jump_profile_id.as_ref(), Some(&first.id));
    assert!(rows[3].jump_profile_id.is_none());
    let route = f.db.route(&rows[1].id).unwrap();
    assert_eq!(route.profiles().len(), 3);
    assert!(route.confirmed(first.fingerprint.unwrap()).is_err());
}

#[test]
fn unavailable_ambiguous_cyclic_and_unsupported_routes_never_fall_back_to_direct() {
    let f = Fixture::new();
    f.saved("same", "first.invalid");
    f.saved("SAME", "second.invalid");
    let (mut pending, preview) = f.plan("Host hidden\nProxyJump missing\nHost downstream\nProxyJump hidden\n\
        Host loop1\nProxyJump loop2\nHost loop2\nProxyJump loop1\nHost self\nProxyJump self\n\
        Host ambiguous\nProxyJump same\nHost chain\nProxyJump one,two\nHost bad\nProxyJump\n\
        Host override\nProxyJump wrong@ok:24\nHost disabled\nProxyCommand ignored\nHost ok\nUser good");
    assert!(preview.rows[0].blocked.unwrap().contains("不存在"));
    assert!(preview.rows[2].blocked.unwrap().contains("循环"));
    assert!(preview.rows[5].blocked.unwrap().contains("多个"));
    assert!(preview.rows[..10].iter().all(|r| r.blocked.is_some()));
    assert_eq!(pending.confirm(&f.db, &preview.token).unwrap(), ImportSummary { imported: 1, skipped: 10 });
    assert_eq!(f.db.list().unwrap().last().unwrap().name, "ok");
}

#[test]
fn conflicts_skip_by_default_rename_both_kinds_and_preserve_local_trust() {
    let f = Fixture::new();
    let local = f.saved("edge", "saved.invalid");
    f.saved("edge (1)", "other.invalid");
    let before = fs::read(f.db.file()).unwrap();
    let text = "Host edge\nHostName different.invalid\nUser guest\nHost copy\nHostName SAVED.invalid\n\
        User operator\nHost app\nUser guest\nProxyJump edge";
    let (mut skip, preview) = f.plan(text);
    assert!(preview.rows[0].blocked.unwrap().contains("名称"));
    assert!(preview.rows[1].blocked.unwrap().contains("用户名"));
    assert!(preview.rows[2].blocked.is_some());
    assert_eq!(skip.confirm(&f.db, &preview.token).unwrap(), ImportSummary { imported: 0, skipped: 3 });
    assert_eq!(fs::read(f.db.file()).unwrap(), before);
    let (mut rename, _) = f.plan(text);
    let preview = rename.preview(None, true).unwrap();
    assert_eq!(preview.rows[0].name, "edge (2)");
    assert_eq!(preview.rows[1].name, "copy (1)");
    assert!(preview.rows[2].jump.as_ref().unwrap().contains("edge (2)"));
    assert_eq!(rename.confirm(&f.db, &preview.token).unwrap().imported, 3);
    let rows = f.db.list().unwrap();
    assert_eq!(rows[0], local);
    rows[0].authorize().unwrap();
    assert!(rows[2..].iter().all(|p| !p.mcp && p.fingerprint.is_none()));
    assert_eq!(rows[4].jump_profile_id.as_ref(), Some(&rows[2].id));
}

#[test]
fn duplicate_direct_login_maps_to_unique_local_only() {
    let f = Fixture::new();
    let first = f.saved("original", "2001:db8::1");
    let (mut pending, preview) = f.plan("Host copy\nHostName 2001:db8:0::1\nUser operator\nHost target\nProxyJump copy");
    assert!(preview.rows[0].blocked.is_some());
    assert_eq!(preview.rows[1].jump.as_deref(), Some("original（已有）"));
    pending.confirm(&f.db, &preview.token).unwrap();
    assert_eq!(f.db.list().unwrap()[1].jump_profile_id.as_ref(), Some(&first.id));
}

#[test]
fn selection_replans_batch_conflicts_dependencies_and_invalidates_old_confirmations() {
    let f = Fixture::new();
    let (mut pending, preview) = f.plan("Host one\nHostName shared.invalid\nHost two\nHostName shared.invalid\n\
        Host child\nProxyJump one\nHost last\nProxyJump child");
    assert!(preview.rows[1].blocked.is_some());
    assert!(pending.preview(Some(&[1,1]), false).is_err());
    assert!(pending.preview(Some(&[100]), false).is_err());
    let next = pending.preview(Some(&[1,2,3]), false).unwrap();
    assert!(!next.rows[0].requested && next.rows[1].blocked.is_none());
    assert!(next.rows[2..].iter().all(|r| r.blocked.is_some()));
    assert!(pending.confirm(&f.db, &preview.token).is_err());
    assert!(!f.db.file().exists());
    assert_eq!(pending.confirm(&f.db, &next.token).unwrap().imported, 1);
    assert!(pending.confirm(&f.db, &next.token).is_err());
    assert_eq!(f.db.list().unwrap()[0].name, "two");
}

#[test]
fn changed_store_aborts_the_whole_batch_without_losing_existing_edits() {
    let f = Fixture::new();
    let (mut pending, preview) = f.plan("Host a\nHost b\nHost c");
    f.saved("concurrent", "new.invalid");
    let before = fs::read(f.db.file()).unwrap();
    assert!(pending.confirm(&f.db, &preview.token).unwrap_err().contains("已变更"));
    assert_eq!(fs::read(f.db.file()).unwrap(), before);
    let event = &f.db.audit().read().unwrap().events[0];
    assert!(!event.success);
    assert_eq!(event.summary, "OpenSSH 导入 0 条连接，跳过 3 条");
}

#[cfg(unix)]
#[test]
fn write_failure_leaves_no_partial_batch_and_can_retry() {
    let f = Fixture::new();
    let (mut pending, preview) = f.plan("Host a\nHost b\nHost c");
    // A dangling directory symlink makes create_dir_all fail even under root.
    // The initial read still sees an empty store.
    std::os::unix::fs::symlink(f.dir.path().join("absent"), &f.db.0).unwrap();
    assert!(pending.confirm(&f.db, &preview.token).unwrap_err().contains("创建数据目录失败"));
    assert!(!f.db.file().exists() && !f.dir.path().join("absent").exists());
    fs::remove_file(&f.db.0).unwrap();
    assert_eq!(pending.confirm(&f.db, &preview.token).unwrap().imported, 3);
    assert_eq!(f.db.list().unwrap().len(), 3);
}

#[test]
fn audit_and_preview_exclude_source_paths_unknown_fields_and_credentials() {
    let f = Fixture::new();
    let (mut pending, preview) = f.plan("Host audit-test\n HostName internal.invalid\n User test-user\n\
        IdentityFile ~/fake-reference\n Password ignored-one\n Passphrase ignored-two\n\
        MCP yes\n Fingerprint ignored-three\n Include ignored-four\nHost *");
    let visible = serde_json::to_string(&preview).unwrap();
    pending.confirm(&f.db, &preview.token).unwrap();
    let stored = fs::read_to_string(f.db.file()).unwrap();
    assert!(!stored.contains("ignored-") && !visible.contains("ignored-"));
    assert!(!visible.contains("fake-reference"));
    let events = f.db.audit().read().unwrap().events;
    assert_eq!(events.len(), 1);
    let event = &events[0];
    assert_eq!(event.action, "importSshConfig");
    assert_eq!(event.summary, "OpenSSH 导入 1 条连接，跳过 1 条「audit-test」");
    assert!(event.server_id.is_none() && event.server_name.is_none() && event.file_name.is_none());
    let json = serde_json::to_string(event).unwrap();
    for item in ["internal.invalid", "test-user", "fake-reference", "ignored-", "selected.conf", f.dir.path().to_str().unwrap()] {
        assert!(!json.contains(item));
    }
    let p = &f.db.list().unwrap()[0];
    assert!(p.fingerprint.is_none() && !p.mcp);
}

#[test]
fn reader_rejects_non_regular_oversized_and_non_utf8_input() {
    let f = Fixture::new();
    assert!(Import::open(&f.db, f.dir.path(), None).is_err());
    let file = f.dir.path().join("test.conf");
    for bytes in [vec![0xff], vec![b' '; 2*1024*1024+1]] {
        fs::write(&file, bytes).unwrap();
        assert!(Import::open(&f.db, &file, None).is_err());
    }
    assert!(!f.db.file().exists());
}

#[test]
fn blocked_chains_do_not_reserve_an_unrelated_valid_target() {
    let f = Fixture::new();
    let (mut pending, preview) = f.plan("Host bad\nHostName shared.invalid\nProxyJump broken\n\
        Host broken\nProxyJump missing\nHost valid\nHostName shared.invalid");
    assert!(preview.rows[0].blocked.is_some());
    assert!(preview.rows[2].blocked.is_none());
    assert_eq!(pending.confirm(&f.db, &preview.token).unwrap().imported, 1);
    assert_eq!(f.db.list().unwrap()[0].name, "valid");
}

#[test]
fn proxyjump_by_unique_saved_address_requires_matching_user_and_port() {
    let f = Fixture::new();
    let edge = f.saved("入口", "edge.invalid");
    let (mut pending, preview) = f.plan("Host target\nProxyJump operator@EDGE.invalid:22\n\
        Host mismatch\nProxyJump edge.invalid:2022");
    assert_eq!(preview.rows[0].jump.as_deref(), Some("入口（已有）"));
    assert!(preview.rows[1].blocked.is_some());
    pending.confirm(&f.db, &preview.token).unwrap();
    assert_eq!(f.db.list().unwrap()[1].jump_profile_id.as_ref(), Some(&edge.id));
}

#[test]
fn absolute_reference_and_none_are_handled_without_key_io() {
    let f = Fixture::new();
    let key = f.dir.path().join("uncreated # reference");
    let (mut pending, preview) = f.plan(&format!("Host key\nIdentityFile \"{}\"\nIdentityFile ~/other\n\
        Host plain\nIdentityFile none\nProxyCommand none\nHost unsupported\nIdentityFile ~/keys/%h", key.display()));
    assert_eq!(pending.confirm(&f.db, &preview.token).unwrap(), ImportSummary { imported: 2, skipped: 1 });
    let rows = f.db.list().unwrap();
    assert!(!key.exists());
    assert_eq!(rows[0].key_path.as_deref(), key.to_str());
    assert!(rows[1].key_path.is_none() && rows[1].auth == Auth::Password);
}

#[test]
fn automatic_suffixes_keep_utf8_names_valid_at_the_byte_limit() {
    let f = Fixture::new();
    let base = format!("{}ab", "名".repeat(42));
    f.saved(&base, "first.invalid");
    let (mut pending, _) = f.plan(&format!("Host {base}\nHostName second.invalid\nHost {base}\nHostName third.invalid"));
    let preview = pending.preview(None, true).unwrap();
    assert!(preview.rows[0].name.ends_with(" (1)") && preview.rows[1].name.ends_with(" (2)"));
    assert!(preview.rows.iter().all(|r| r.name.len()<=128));
    assert_eq!(pending.confirm(&f.db, &preview.token).unwrap().imported, 2);
}

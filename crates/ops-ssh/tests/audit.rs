//! Journal tests use only temporary stores and invented metadata.
use ops_ssh::{audit::{Action, Event, Target, LIMIT}, Profile, Store};
use serde_json::json;
use std::{collections::HashSet, fs, io::Write, sync::{Arc, Barrier}, thread};

fn profile() -> Profile {
    serde_json::from_value(json!({
        "id":"", "name":"测试节点", "host":"demo.invalid", "port":22,
        "username":"fixture-user", "auth":"password"
    })).unwrap()
}

#[test]
fn broadcast_journals_only_known_target_identities_and_counts() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let first = db.save(profile()).unwrap();
    let mut other = profile();
    other.name = "第二节点".into();
    other.host = "second.invalid".into();
    let second = db.save(other).unwrap();
    db.audit().clear().unwrap();
    db.audit_broadcast(&[]);
    assert_eq!(db.audit().read().unwrap().events.len(), 1);
    db.audit_broadcast(&[(first.id.clone(), true), (second.id.clone(), false), ("unknown-input".into(), false)]);
    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.events.len(), 2);
    let mut record = json!(snapshot.events[0]);
    record.as_object_mut().unwrap().remove("timestamp");
    assert_eq!(record, json!({
        "source":"desktop", "processId":std::process::id(), "category":"terminal",
        "action":"broadcast", "summary":"终端命令广播 · 成功 1 · 失败 2", "success":false,
        "serverName":"测试节点、第二节点", "serverId":format!("{}、{}", first.id, second.id)
    }));
    db.audit_broadcast(&[(second.id, true)]);
    let snapshot = db.audit().read().unwrap();
    assert!(snapshot.events[0].success);
    assert_eq!(snapshot.events[0].summary, "终端命令广播 · 成功 1 · 失败 0");
    assert!(!fs::read_to_string(snapshot.path).unwrap().contains("unknown-input"));
}

#[test]
fn service_events_contain_only_identity_static_action_and_outcome() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut server = profile();
    server.id = "demo-id".into();
    let log = db.audit();
    for success in [true, false] {
        log.record(&Target::from(&server), Action::ListServices, success);
        let mut event = json!(log.read().unwrap().events[0]);
        event.as_object_mut().unwrap().remove("timestamp");
        assert_eq!(event, json!({
            "source":"desktop", "processId":std::process::id(),
            "category":"services", "action":"listServices", "summary":"读取 systemd 服务状态",
            "success":success, "serverId":"demo-id", "serverName":"测试节点",
        }));
    }
}

#[test]
fn process_events_only_include_the_static_action_outcome_and_known_identity() {
    check_snapshot_events(|| Action::ListProcesses, "processes", "listProcesses", "读取进程状态");
}

#[test]
fn interface_events_only_include_the_static_action_outcome_and_known_identity() {
    check_snapshot_events(|| Action::ListInterfaces, "interfaces", "listInterfaces", "读取网络接口");
}

#[test]
fn filesystem_events_only_include_the_static_action_outcome_and_known_identity() {
    check_snapshot_events(|| Action::ListFilesystems, "filesystems", "listFilesystems", "读取文件系统容量");
}

#[test]
fn port_events_only_include_the_static_action_outcome_and_known_identity() {
    check_snapshot_events(|| Action::ListPorts, "ports", "listPorts", "读取监听端口");
}

#[test]
fn container_events_only_include_the_static_action_outcome_and_known_identity() {
    check_snapshot_events(|| Action::ListContainers, "containers", "listContainers", "读取 Docker 容器状态");
}

fn check_snapshot_events(action: fn() -> Action<'static>, category: &str, name: &str, summary: &str) {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let saved = db.save(profile()).unwrap();
    let log = db.audit();
    for (known, success) in [(true,true), (true,false), (false,false)] {
        let target = if known { Target::from(&saved) } else { Target::default() };
        log.record(&target, action(), success);
        let mut event = json!(log.read().unwrap().events[0]);
        event.as_object_mut().unwrap().remove("timestamp");
        assert_eq!(event, json!({
            "source":"desktop", "processId":std::process::id(), "success":success,
            "category":category, "action":name, "summary":summary,
            "serverId":known.then_some(&saved.id), "serverName":known.then_some("测试节点"),
        }));
    }
}

#[test]
fn append_round_trip_and_desktop_operations_have_stable_targets() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let log = db.audit();
    let empty = log.read().unwrap();
    assert!(empty.events.is_empty());
    assert_eq!(empty.size_bytes, 0);
    assert_eq!(std::path::Path::new(&empty.path), dir.path().join("audit.jsonl"));

    let mut p = db.save(profile()).unwrap();
    p.name = "已改名".into();
    db.save(p.clone()).unwrap();
    let backup = dir.path().join("backup.json");
    db.export_backup(&backup).unwrap();
    db.delete(&p.id).unwrap();
    db.import_backup(&backup).unwrap();
    let target = Target::from(&p);
    log.record(&target, Action::Connect, true);
    log.record(&target, Action::Upload("folder/demo.txt", Some(0)), true);
    log.record(&target, Action::Download("folder/data.txt", Some(42)), false);
    log.record(&target, Action::Fill("巡检"), true);
    log.record(&target, Action::Disconnect, false);

    let snapshot = log.read().unwrap();
    let raw = fs::read_to_string(snapshot.path).unwrap();
    assert_eq!(snapshot.size_bytes, raw.len() as u64);
    assert!(raw.ends_with('\n') && !raw.contains("folder/") && !raw.contains("backup.json"));
    let rows: Vec<Event> = raw.lines().map(|s| serde_json::from_str(s).unwrap()).collect();
    assert_eq!(rows.iter().map(|r| r.action.as_str()).collect::<Vec<_>>(),
        ["create", "update", "export", "delete", "import", "connect", "upload", "download", "fill", "disconnect"]);
    assert!(rows.iter().all(|r| r.timestamp > 0 && r.source == "desktop" && !r.summary.is_empty()));
    for r in rows.iter().filter(|r| r.category != "config") {
        assert_eq!(r.server_id.as_deref(), Some(p.id.as_str()));
        assert_eq!(r.server_name.as_deref(), Some(if r.action == "create" { "测试节点" } else { "已改名" }));
    }
    assert_eq!(rows[6].file_name.as_deref(), Some("demo.txt"));
    assert_eq!(rows[6].size_bytes, Some(0));
    assert_eq!(rows[7].size_bytes, Some(42));
    assert!(!rows[7].success);
    assert_eq!(rows[8].snippet_name.as_deref(), Some("巡检"));
    assert_eq!(snapshot.events, rows.into_iter().rev().collect::<Vec<_>>());
}

#[test]
fn parallel_writers_keep_all_unique_lines() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let barrier = Arc::new(Barrier::new(8));
    let threads: Vec<_> = (0..8).map(|i| {
        let gate = barrier.clone();
        let log = db.audit();
        thread::spawn(move || {
            gate.wait();
            for j in 0..80 {
                log.record(&Target::default(), Action::Fill(&format!("样例-{i}-{j}")), true);
            }
        })
    }).collect();
    for writer in threads { writer.join().unwrap(); }
    let raw = fs::read_to_string(db.0.join("audit.jsonl")).unwrap();
    let names: HashSet<_> = raw.lines().map(|s|
        serde_json::from_str::<Event>(s).unwrap().snippet_name.unwrap()).collect();
    assert_eq!(names.len(), 640);
    assert_eq!(db.audit().read().unwrap().events.len(), 640);
}

#[test]
fn rotates_before_limit_and_keeps_exactly_one_previous_generation() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let log = db.audit();
    let path = db.0.join("audit.jsonl");
    let old = db.0.join("audit.jsonl.1");
    for i in 0..3 {
        log.record(&Target::default(), Action::Fill(&format!("第{i}次")), true);
        assert!(path.metadata().unwrap().len() < LIMIT);
        if i < 2 {
            // Model a nearly full journal with an incomplete final row.
            fs::OpenOptions::new().write(true).open(&path).unwrap().set_len(LIMIT - 1).unwrap();
        }
    }
    assert_eq!(old.metadata().unwrap().len(), LIMIT - 1);
    let snapshot = log.read().unwrap();
    assert_eq!(snapshot.size_bytes, path.metadata().unwrap().len());
    assert_eq!(snapshot.events.iter().map(|r| r.snippet_name.as_deref().unwrap()).collect::<Vec<_>>(),
        ["第2次", "第1次"]);
    assert_eq!(fs::read_dir(&db.0).unwrap().count(), 3); // two logs plus the stable lock
}

#[test]
fn invalid_bytes_and_partial_tail_do_not_swallow_the_next_event() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let log = db.audit();
    let path = db.0.join("audit.jsonl");
    log.record(&Target::default(), Action::Connect, true);
    fs::OpenOptions::new().append(true).open(&path).unwrap()
        .write_all(b"\xff\xfe\n{}\n[123]\nnot-json\n{\"timestamp\":").unwrap();
    log.record(&Target::default(), Action::Disconnect, false);
    let snapshot = log.read().unwrap();
    assert_eq!(snapshot.events.len(), 2);
    assert_eq!(snapshot.events[0].action, "disconnect");
    assert_eq!(snapshot.events[1].action, "connect");
}

#[test]
fn clear_removes_both_generations_and_keeps_only_the_marker() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let log = db.audit();
    log.record(&Target::default(), Action::Connect, true);
    fs::copy(db.0.join("audit.jsonl"), db.0.join("audit.jsonl.1")).unwrap();
    log.clear().unwrap();
    assert!(!db.0.join("audit.jsonl.1").exists());
    let snapshot = log.read().unwrap();
    assert_eq!(fs::read_to_string(snapshot.path).unwrap().lines().count(), 1);
    assert_eq!(snapshot.events.len(), 1);
    let marker = &snapshot.events[0];
    assert_eq!(marker.summary, "日志已清空");
    assert_eq!(marker.category, "audit");
    assert!(marker.success);
}

#[test]
fn recording_failure_leaves_primary_results_intact_and_clear_reports_errors() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    fs::create_dir(db.0.join("audit.lock")).unwrap();
    let p = db.save(profile()).unwrap();
    assert_eq!(db.get(&p.id).unwrap(), p);
    assert!(db.audit().clear().is_err());
    assert!(db.audit().read().is_err());
    db.delete(&p.id).unwrap();
    assert!(db.list().unwrap().is_empty());
}

#[test]
fn rejected_credentials_private_paths_and_file_contents_never_reach_the_log() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let backup = dir.path().join("fixture-backup.json");
    let mut row = serde_json::to_value(profile()).unwrap();
    row["password"] = json!("fictional-password-837");
    fs::write(&backup, json!({"version":1,"servers":[row]}).to_string()).unwrap();
    assert!(db.import_backup(&backup).is_err());
    let mut p = profile();
    p.auth = ops_ssh::Auth::Key;
    p.key_path = Some(db.0.join("unused-private-path").to_string_lossy().into_owned());
    let saved = db.save(p).unwrap();
    let pinned = db.pin(&saved, &format!("SHA256:{}", "A".repeat(43))).unwrap();
    db.save(pinned).unwrap();
    for name in ["audit.jsonl", "audit.jsonl.1", "audit.lock"] {
        assert!(db.export_backup(&db.0.join(name)).is_err());
    }
    let raw = fs::read_to_string(db.0.join("audit.jsonl")).unwrap();
    assert!(!db.audit().read().unwrap().events.last().unwrap().success);
    assert!(raw.contains("测试节点"));
    for forbidden in ["password", "fictional-password-837", "unused-private-path", "keyPath",
                      "fingerprint", "SHA256:", "fixture-backup", "fixture-user", "demo.invalid"] {
        assert!(!raw.contains(forbidden));
    }
}

#[test]
fn a_stalled_writer_cannot_hold_up_the_main_operation_indefinitely() {
    use std::{sync::mpsc, time::Duration};
    let dir = tempfile::tempdir().unwrap();
    let lock = fs::File::create(dir.path().join("audit.lock")).unwrap();
    lock.lock().unwrap();
    let db = Store(dir.path().into());
    let (tx, rx) = mpsc::channel();
    let writer = thread::spawn(move || tx.send(db.save(profile())).unwrap());
    let outcome = rx.recv_timeout(Duration::from_secs(4)).unwrap();
    assert!(outcome.is_ok());
    assert!(!dir.path().join("audit.jsonl").exists());
    drop(lock);
    writer.join().unwrap();
    let db = Store(dir.path().into());
    db.delete(&outcome.unwrap().id).unwrap();
    assert_eq!(db.audit().read().unwrap().events[0].action, "delete");
}

#[test]
fn external_oversize_corruption_does_not_hide_valid_tail_or_new_generation() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let log = db.audit();
    let path = db.0.join("audit.jsonl");
    log.record(&Target::default(), Action::Connect, true);
    let valid = fs::read(&path).unwrap();
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    file.set_len(LIMIT + 2048).unwrap();
    file.write_all(b"\n").unwrap();
    file.write_all(&valid).unwrap();
    drop(file);
    let before = log.read().unwrap();
    assert_eq!(before.size_bytes, path.metadata().unwrap().len());
    assert_eq!(before.events.len(), 1);
    log.record(&Target::default(), Action::Disconnect, true);
    let after = log.read().unwrap();
    assert!(after.size_bytes < LIMIT);
    assert_eq!(after.events.iter().map(|e| e.action.as_str()).collect::<Vec<_>>(), ["disconnect", "connect"]);
}

#[test]
fn terminal_copy_and_export_events_exclude_text_paths_and_names() {
    check_snapshot_events(|| Action::CopyTerminal, "terminal", "copyTerminal", "复制终端文本");
    check_snapshot_events(|| Action::ExportTerminal, "terminal", "exportTerminal", "导出终端文本");
}

//! Exercise the public journal API with local, invented JSONL fixtures.
use ops_ssh::{
    audit::{Action, Event, Snapshot, Target, LIMIT},
    Profile, Store,
};
use serde_json::json;
use std::{
    fs::{self, File},
    io::{ErrorKind, Seek, SeekFrom, Write},
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;

fn store() -> (TempDir, Store) {
    let root = env!("CARGO_TARGET_TMPDIR");
    fs::create_dir_all(root).unwrap();
    let dir = tempfile::tempdir_in(root).unwrap();
    let db = Store(dir.path().to_owned());
    (dir, db)
}

fn fixture(summary: &str) -> serde_json::Value {
    json!({
        "timestamp": 12, "source": "desktop", "processId": 7,
        "category": "terminal", "action": "connect", "success": true, "summary": summary,
    })
}

fn row(timestamp: u64, summary: &str) -> String {
    let mut item = fixture(summary);
    item["timestamp"] = json!(timestamp);
    item.to_string()
}

fn summaries(snapshot: &Snapshot) -> Vec<&str> {
    snapshot.events.iter().map(|e| e.summary.as_str()).collect()
}

#[test]
fn missing_directories_empty_files_and_old_only_snapshots() {
    let (dir, _) = store();
    let root = dir.path().join("missing/nested");
    let log = Store(root.clone()).audit();
    let current = root.join("audit.jsonl");
    let old = root.join("audit.jsonl.1");
    let empty = log.read().unwrap();
    assert!(empty.events.is_empty());
    assert_eq!(empty.size_bytes, 0);
    assert_eq!(Path::new(&empty.path), current);
    assert!(root.join("audit.lock").is_file());
    assert!(!current.exists() && !old.exists());

    fs::write(&current, []).unwrap();
    fs::write(&old, []).unwrap();
    assert!(log.read().unwrap().events.is_empty());
    fs::write(&old, row(1, "previous")).unwrap();
    fs::remove_file(&current).unwrap();
    let previous = log.read().unwrap();
    assert_eq!(previous.size_bytes, 0);
    assert_eq!(summaries(&previous), ["previous"]);
    log.clear().unwrap();
    assert_eq!(summaries(&log.read().unwrap()), ["日志已清空"]);
    assert!(!old.exists());

    let fresh = Store(dir.path().join("first/write"));
    fresh.audit().record(&Target::default(), Action::Connect, true);
    assert_eq!(summaries(&fresh.audit().read().unwrap()), ["建立终端连接"]);
    #[cfg(unix)]
    for name in ["audit.lock", "audit.jsonl"] {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fresh.0.join(name).metadata().unwrap().permissions().mode() & 0o777, 0o600);
    }
}

#[test]
fn damaged_records_and_truncated_utf8_are_isolated_before_and_after_append() {
    let (_dir, db) = store();
    let current = db.0.join("audit.jsonl");
    let old = db.0.join("audit.jsonl.1");
    fs::write(&old, format!("{}\n{{\"timestamp\":", row(1, "old"))).unwrap();
    // Serde also accepts positional structs unless the JSONL reader requires an object.
    let array = r#"[3,"desktop",7,"terminal","connect",null,null,true,"array",null,null,null,null,null,null]"#;
    let mut bytes = format!(" {}\r\n\n{array}\n{}\n", row(2, "before"), row(3, "")).into_bytes();
    bytes.extend_from_slice(b"\xff\n{}\nnot-json\n");
    bytes.extend_from_slice(row(4, "after").as_bytes());
    bytes.extend_from_slice(b"\n{\"summary\":\"\xe4\xb8");
    fs::write(&current, &bytes).unwrap();
    let log = db.audit();
    let snapshot = log.read().unwrap();
    assert_eq!(snapshot.size_bytes, bytes.len() as u64);
    assert_eq!(summaries(&snapshot), ["after", "before", "old"]);
    assert_eq!(fs::read(&current).unwrap(), bytes);

    log.record(&Target::default(), Action::Disconnect, false);
    bytes.push(b'\n');
    assert!(fs::read(&current).unwrap().starts_with(&bytes));
    assert_eq!(summaries(&log.read().unwrap()), ["断开终端连接", "after", "before", "old"]);
}

#[test]
fn clock_rollback_sorts_by_time_then_reverse_append_order_across_generations() {
    let (_dir, db) = store();
    let max = 8_640_000_000_000_000;
    let old = [row(max, "latest"), row(20, "old tie"), row(10, "old low")];
    let current = [
        row(20, "first tie"), row(0, "epoch"), row(max + 1, "invalid"),
        row(20, "second tie"), row(10, "new low"),
    ];
    fs::write(db.0.join("audit.jsonl.1"), old.join("\n")).unwrap();
    fs::write(db.0.join("audit.jsonl"), current.join("\n")).unwrap();
    let snapshot = db.audit().read().unwrap();
    assert_eq!(summaries(&snapshot),
        ["latest", "second tie", "first tie", "old tie", "new low", "old low", "epoch"]);
}

#[test]
fn oversize_read_keeps_a_row_exactly_on_the_boundary_but_skips_a_partial_one() {
    let (_dir, db) = store();
    for (name, prefix, first, next) in [
        ("audit.jsonl", b"junk\n", "boundary", "current"),
        ("audit.jsonl.1", b"junk!", "partial", "previous"),
    ] {
        let mut file = File::create(db.0.join(name)).unwrap();
        file.write_all(prefix).unwrap();
        writeln!(file, "{}", row(2, first)).unwrap();
        writeln!(file, "{}", row(1, next)).unwrap();
        file.set_len(LIMIT + prefix.len() as u64).unwrap();
    }
    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.size_bytes, LIMIT + 5);
    assert_eq!(summaries(&snapshot), ["boundary", "current", "previous"]);
}

#[test]
fn rotation_counts_the_separator_and_only_rotates_past_the_limit() {
    let (_dir, db) = store();
    let log = db.audit();
    let current = db.0.join("audit.jsonl");
    let old = db.0.join("audit.jsonl.1");
    let record = || log.record(&Target::default(), Action::Connect, true);
    record();
    // Measure the actual timestamp and PID widths instead of assuming a fixed JSON size.
    let line_size = current.metadata().unwrap().len();
    for separate in [false, true] {
        for overflow in [false, true] {
            let size = LIMIT + u64::from(overflow) - line_size - u64::from(separate);
            let mut tail = format!("\n{}", row(2, "tail"));
            if !separate { tail.push('\n'); }
            let mut file = File::create(&current).unwrap();
            file.seek(SeekFrom::Start(size - tail.len() as u64)).unwrap();
            file.write_all(tail.as_bytes()).unwrap();
            drop(file);
            let previous = row(1, "previous");
            fs::write(&old, &previous).unwrap();

            record();
            let snapshot = log.read().unwrap();
            if overflow {
                assert_eq!(snapshot.size_bytes, line_size);
                assert_eq!(old.metadata().unwrap().len(), size);
                assert_eq!(summaries(&snapshot), ["建立终端连接", "tail"]);
            } else {
                assert_eq!(snapshot.size_bytes, LIMIT);
                assert_eq!(fs::read_to_string(&old).unwrap(), previous);
                assert_eq!(summaries(&snapshot), ["建立终端连接", "tail", "previous"]);
            }
        }
    }
}

#[test]
fn contention_times_out_without_mutation_and_recovers_after_unlock() {
    let (_dir, db) = store();
    let current = db.0.join("audit.jsonl");
    let old = db.0.join("audit.jsonl.1");
    fs::write(&current, row(2, "current")).unwrap();
    fs::write(&old, row(1, "old")).unwrap();
    let guard = File::create(db.0.join("audit.lock")).unwrap();
    guard.lock().unwrap();

    // Keep an independent deadline so a regression to a blocking lock cannot hang the suite.
    let (tx, rx) = mpsc::channel();
    let log = db.audit();
    let worker = thread::spawn(move || {
        let start = Instant::now();
        let read = log.read().err().map(|e| e.kind());
        let read_time = start.elapsed();
        let start = Instant::now();
        let clear = log.clear().err().map(|e| e.kind());
        let clear_time = start.elapsed();
        let start = Instant::now();
        log.record(&Target::default(), Action::Disconnect, false);
        tx.send((read, clear, [read_time, clear_time, start.elapsed()])).unwrap();
    });
    let result = rx.recv_timeout(Duration::from_secs(8));
    drop(guard);
    worker.join().unwrap();
    let (read, clear, durations) = result.unwrap();
    assert_eq!(read, Some(ErrorKind::TimedOut));
    assert_eq!(clear, Some(ErrorKind::TimedOut));
    for elapsed in durations {
        assert!(elapsed >= Duration::from_millis(500), "gave up early: {elapsed:?}");
    }
    assert_eq!(fs::read_to_string(&current).unwrap(), row(2, "current"));
    assert_eq!(fs::read_to_string(&old).unwrap(), row(1, "old"));

    let log = db.audit();
    log.record(&Target::default(), Action::Connect, true);
    assert_eq!(summaries(&log.read().unwrap()), ["建立终端连接", "current", "old"]);
    log.clear().unwrap();
    assert_eq!(summaries(&log.read().unwrap()), ["日志已清空"]);
}

#[test]
fn invalid_rotation_destination_is_preserved_and_explicit_operations_report_errors() {
    let (_dir, db) = store();
    let log = db.audit();
    let current = db.0.join("audit.jsonl");
    let old = db.0.join("audit.jsonl.1");
    File::create(&current).unwrap().set_len(LIMIT).unwrap();
    fs::create_dir(&old).unwrap();
    log.record(&Target::default(), Action::Connect, true);
    assert_eq!(log.read().err().unwrap().kind(), ErrorKind::InvalidInput);
    assert_eq!(log.clear().unwrap_err().kind(), ErrorKind::InvalidInput);
    assert!(old.is_dir());
    assert_eq!(current.metadata().unwrap().len(), LIMIT);
    fs::remove_dir(&old).unwrap();
    log.record(&Target::default(), Action::Disconnect, false);
    assert_eq!(summaries(&log.read().unwrap()), ["断开终端连接"]);
}

fn profile(name: &str) -> Profile {
    serde_json::from_value(json!({
        "id": "", "name": name, "host": "fixture.invalid", "port": 22,
        "username": "fixture-user", "auth": "password"
    })).unwrap()
}

fn records(db: &Store) -> Vec<Event> {
    fs::read_to_string(db.0.join("audit.jsonl")).unwrap().lines()
        .map(|s| serde_json::from_str(s).unwrap()).collect()
}

#[test]
fn individual_labels_are_omitted_whole_past_the_utf8_byte_limit() {
    let (_dir, db) = store();
    let log = db.audit();
    let label = "🦀".repeat(32);
    let file = "🦀".repeat(256);
    let mut p = profile(&label);
    p.id = label.clone();
    let exact = Target::from(&p);
    log.record(&exact, Action::Fill(&label), true);
    log.record(&exact, Action::Download(&format!("/fixture-dir/{file}"), Some(12)), true);
    p.id.push('x');
    p.name.push('x');
    let over = Target::from(&p);
    log.record(&over, Action::Fill(&p.name), false);
    log.record(&over, Action::Upload(&format!("fixture-dir\\{file}x"), Some(0)), false);

    let rows = records(&db);
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0].server_id.as_ref(), Some(&label));
    assert_eq!(rows[0].server_name.as_ref(), Some(&label));
    assert_eq!(rows[0].snippet_name.as_ref(), Some(&label));
    assert_eq!(rows[1].file_name.as_ref(), Some(&file));
    for event in &rows[2..] {
        assert!(event.server_id.is_none() && event.server_name.is_none());
        assert!(event.snippet_name.is_none() && event.file_name.is_none());
        assert!(!event.success);
    }
    assert_eq!(rows[3].size_bytes, Some(0));
    assert!(!fs::read_to_string(db.0.join("audit.jsonl")).unwrap().contains("fixture-dir"));
    assert_eq!(log.read().unwrap().events.len(), 4);
}

#[test]
fn only_static_allowlisted_mcp_commands_survive_and_paths_stay_out() {
    let (_dir, db) = store();
    let log = db.audit();
    let target = Target::lookup(&db, "unrecognized-input");
    for (tool, command) in [
        ("exec_command", "uptime"),
        ("exec_command", "uptime fake-argument"),
        ("list_files", "uptime"),
        ("unknown-input", "fake-argument"),
    ] {
        log.record(&target, Action::Mcp {
            tool, command: Some(command), duration: Duration::from_millis(42),
        }, false);
    }
    for label in ["/fake-path/demo", r"C:\fake-path\demo", "SHA256:fixture", "PRIVATE KEY fixture", "a\nb"] {
        log.record(&target, Action::Fill(label), true);
    }
    log.record(&target, Action::CancelDownload(r"C:\fake-path\example.txt", None), false);
    let rows = records(&db);
    assert_eq!(rows.len(), 10);
    assert_eq!(rows[0].command.as_deref(), Some("uptime"));
    assert!(rows[1..].iter().all(|e| e.command.is_none()));
    assert_eq!(rows[3].tool.as_deref(), Some("unknown"));
    assert!(rows.iter().all(|e| e.snippet_name.is_none() && e.server_id.is_none()));
    assert_eq!(rows[9].file_name.as_deref(), Some("example.txt"));
    let raw = fs::read_to_string(db.0.join("audit.jsonl")).unwrap();
    for excluded in ["fake-argument", "unrecognized-input", "unknown-input", "fake-path", "SHA256:", "PRIVATE KEY"] {
        assert!(!raw.contains(excluded));
    }
}

#[test]
fn import_budget_includes_counts_and_delimiters_and_preserves_older_long_rows() {
    let (_dir, db) = store();
    let log = db.audit();
    let counts = "OpenSSH 导入 489 条连接，跳过 0 条";
    let mut names = vec!["a".repeat(128); 488];
    let remaining = 64 * 1024 - counts.len() - 488 * 128 - 489 * "「」".len();
    assert!((1..128).contains(&remaining));
    names.push("b".repeat(remaining));
    log.record(&Target::default(), Action::ImportSshConfig { names: &names, skipped: 0 }, true);
    names.last_mut().unwrap().push('b');
    log.record(&Target::default(), Action::ImportSshConfig { names: &names, skipped: 0 }, true);
    let mut rows = records(&db);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].summary.len(), 64 * 1024);
    assert_eq!(rows[1].summary, counts);

    // An old writer could have retained all names, even one byte over the new budget.
    let mut legacy = rows.remove(0);
    legacy.summary.insert(legacy.summary.len() - '」'.len_utf8(), 'b');
    fs::write(db.0.join("audit.jsonl.1"), serde_json::to_vec(&legacy).unwrap()).unwrap();
    let snapshot = log.read().unwrap();
    assert_eq!(snapshot.events.len(), 3);
    assert!(snapshot.events.contains(&legacy));
}

#[test]
fn large_import_keeps_counts_without_rotating_away_previous_history() {
    let (_dir, db) = store();
    let log = db.audit();
    let old = db.0.join("audit.jsonl.1");
    fs::write(&old, row(1, "previous")).unwrap();
    log.record(&Target::default(), Action::Connect, true);
    // Quotes need escaping. Without a bound the serialized line alone exceeds 5 MiB.
    let names = vec!["\"".repeat(128); 20_100];
    log.record(&Target::default(), Action::ImportSshConfig { names: &names, skipped: 7 }, true);
    assert_eq!(fs::read_to_string(&old).unwrap(), row(1, "previous"));
    let rows = records(&db);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1].summary, "OpenSSH 导入 20100 条连接，跳过 7 条");
    assert!(rows[1].success);
    assert_eq!(log.read().unwrap().events.len(), 3);
}

#[test]
fn broadcast_omits_both_identity_lists_if_one_overflows_but_counts_every_result() {
    let (_dir, db) = store();
    let saved = db.save(profile(&"a".repeat(128))).unwrap();
    let mut last = db.save(profile(&"b".repeat(36))).unwrap();
    // 500 full names, 500 three-byte separators and a 36-byte name fill 64 KiB.
    let mut outcomes = vec![(saved.id, true); 500];
    outcomes.push((last.id.clone(), true));
    db.audit_broadcast(&outcomes);
    last.name.push('b');
    db.save(last).unwrap();
    outcomes.push(("unknown-input".into(), false));
    db.audit_broadcast(&outcomes);
    let rows: Vec<_> = records(&db).into_iter().filter(|e| e.action == "broadcast").collect();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].server_name.as_ref().unwrap().len(), 64 * 1024);
    assert!(rows[0].server_id.is_some());
    assert!(rows[1].server_name.is_none() && rows[1].server_id.is_none());
    assert_eq!(rows[1].summary, "终端命令广播 · 成功 501 · 失败 1");
    assert!(!rows[1].success);
    assert_eq!(db.audit().read().unwrap().events.len(), 5);
}

#[test]
fn blank_and_invalid_only_files_allow_a_fresh_append() {
    let (_dir, db) = store();
    let log = db.audit();
    let blank = format!("  \r\n\n{}\n{{", row(2, "　 "));
    fs::write(db.0.join("audit.jsonl"), &blank).unwrap();
    fs::write(db.0.join("audit.jsonl.1"), "\r\n\t\n").unwrap();
    let snapshot = log.read().unwrap();
    assert_eq!(snapshot.size_bytes, blank.len() as u64);
    assert!(snapshot.events.is_empty());
    log.record(&Target::default(), Action::Connect, false);
    assert_eq!(summaries(&log.read().unwrap()), ["建立终端连接"]);
}

#[test]
fn invalid_timestamps_are_local_to_one_row_and_identical_events_survive_rollback() {
    let (_dir, db) = store();
    let duplicate = row(12, "same");
    let mut current = vec![duplicate.clone(), row(0, "epoch")];
    for bad in [json!(-1), json!(0.25), json!(1.0), json!(null), json!(false),
                json!("12"), json!(u64::MAX), json!(8_640_000_000_000_001u64)] {
        let mut item = fixture("invalid");
        item["timestamp"] = bad;
        current.push(item.to_string());
    }
    current.extend([row(12, "tie"), duplicate.clone(), row(11, "rollback")]);
    let old = [row(8_640_000_000_000_000, "max"), duplicate, row(12, "old tie")];
    fs::write(db.0.join("audit.jsonl"), current.join("\n")).unwrap();
    fs::write(db.0.join("audit.jsonl.1"), old.join("\n")).unwrap();
    let first = db.audit().read().unwrap();
    assert_eq!(summaries(&first), ["max", "same", "tie", "same", "old tie", "same", "rollback", "epoch"]);
    assert_eq!(first.events[1], first.events[3]);
    assert_eq!(first.events[1], first.events[5]);
    assert_eq!(db.audit().read().unwrap().events, first.events);
}

#[test]
fn text_controls_are_omitted_before_writing_but_combining_text_and_emoji_round_trip() {
    let (_dir, db) = store();
    let log = db.audit();
    let valid = "演示 e\u{301} 👩\u{200d}💻 خادم";
    let controls = ['\0', '\t', '\r', '\n', '\u{1b}', '\u{7f}', '\u{85}', '\u{2028}', '\u{2029}',
        '\u{061c}', '\u{200e}', '\u{200f}', '\u{202a}', '\u{202e}', '\u{2066}', '\u{2069}',
        '\u{200b}', '\u{2060}', '\u{feff}'];
    let mut p = profile(valid);
    p.id = valid.into();
    let target = Target::from(&p);
    log.record(&target, Action::Fill(valid), true);
    log.record(&target, Action::Upload(valid, Some(0)), true);
    for c in controls {
        let unsafe_name = format!("left{c}right");
        p.name = unsafe_name.clone();
        p.id = unsafe_name.clone();
        let bad = Target::from(&p);
        log.record(&bad, Action::Fill(&unsafe_name), false);
        log.record(&bad, Action::Download(&unsafe_name, None), false);
    }
    let rows = records(&db);
    assert_eq!(rows.len(), 2 + 2 * controls.len());
    assert_eq!(rows[0].snippet_name.as_deref(), Some(valid));
    assert_eq!(rows[1].file_name.as_deref(), Some(valid));
    assert_eq!(rows[1].server_name.as_deref(), Some(valid));
    assert_eq!(rows[1].server_id.as_deref(), Some(valid));
    for event in &rows[2..] {
        assert!(event.server_id.is_none() && event.server_name.is_none());
        assert!(event.file_name.is_none() && event.snippet_name.is_none());
        assert!(!event.success);
    }
    let snapshot = log.read().unwrap();
    assert_eq!(snapshot.events.len(), rows.len());
    assert!(snapshot.events.contains(&rows[0]) && snapshot.events.contains(&rows[1]));
}

#[test]
fn invalid_required_text_skips_only_its_row_and_unsafe_optional_fields_are_removed() {
    let (_dir, db) = store();
    let mut lines = vec![row(1, "before")];
    for key in ["source", "category", "action", "summary"] {
        for text in ["a\nb", "a\u{1b}b", "a\u{2028}b", "a\u{202e}b", "a\u{2069}b"] {
            let mut item = fixture("bad");
            item[key] = json!(text);
            lines.push(item.to_string());
        }
    }
    for key in ["category", "action", "summary"] {
        let mut item = fixture("blank");
        item[key] = json!("　");
        lines.push(item.to_string());
    }
    let mut item = fixture("保留");
    item["action"] = json!("新操作👩\u{200d}💻");
    item["category"] = json!("扩展");
    item["serverId"] = json!("fixture-id");
    item["serverName"] = json!("a\u{202e}b");
    item["fileName"] = json!("a\r\nb");
    item["snippetName"] = json!("a\u{2066}b");
    lines.push(item.to_string());
    lines.push(row(13, "after"));
    let raw = lines.join("\n");
    let path = db.0.join("audit.jsonl");
    fs::write(&path, &raw).unwrap();
    let snapshot = db.audit().read().unwrap();
    assert_eq!(summaries(&snapshot), ["after", "保留", "before"]);
    let event = &snapshot.events[1];
    assert_eq!(event.action, "新操作👩\u{200d}💻");
    assert_eq!(event.category, "扩展");
    assert_eq!(event.server_id.as_deref(), Some("fixture-id"));
    assert!(event.server_name.is_none() && event.file_name.is_none() && event.snippet_name.is_none());
    assert_eq!(fs::read_to_string(path).unwrap(), raw);
}

#[test]
fn long_summaries_truncate_at_utf8_boundaries_without_aliasing_identifiers() {
    let (_dir, db) = store();
    let exact = "🦀".repeat(256);
    let prefix = "界".repeat(340);
    let mut large = fixture(&format!("{prefix}🦀x"));
    large["serverId"] = json!("a".repeat(129));
    large["serverName"] = json!("界".repeat(43));
    large["fileName"] = json!(format!("{exact}x"));
    large["snippetName"] = json!("🦀".repeat(33));
    let mut lines = vec![row(1, &exact), large.to_string()];
    for key in ["source", "category", "action"] {
        let mut invalid = fixture("overlong identifier");
        invalid[key] = json!("界".repeat(43));
        lines.push(invalid.to_string());
    }
    fs::write(db.0.join("audit.jsonl"), lines.join("\n")).unwrap();
    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.events.len(), 2);
    assert_eq!(snapshot.events[1].summary, exact);
    let event = &snapshot.events[0];
    assert_eq!(event.summary, format!("{prefix}…"));
    assert!(event.server_id.is_none() && event.server_name.is_none());
    assert!(event.file_name.is_none() && event.snippet_name.is_none());
}

#[test]
fn full_legacy_broadcast_lists_remain_readable() {
    let (_dir, db) = store();
    let names = vec!["节点"; 8000].join("、");
    assert!(names.len() > 64 * 1024);
    let mut previous = fixture("终端命令广播");
    previous["action"] = json!("broadcast");
    previous["serverName"] = json!(names);
    fs::write(db.0.join("audit.jsonl.1"), previous.to_string()).unwrap();
    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.events[0].server_name.as_ref(), Some(&names));
}

#[test]
fn failure_details_cannot_reenter_snapshots_through_untrusted_mcp_metadata() {
    let (_dir, db) = store();
    let mut item = fixture("调用只读工具");
    item["source"] = json!("mcp");
    item["category"] = json!("mcp");
    item["action"] = json!("call");
    item["success"] = json!(false);
    item["tool"] = json!("exec_command");
    item["command"] = json!("uptime password=fixture-only");
    item["serverName"] = json!("PRIVATE KEY fixture-only");
    let mut lines = vec![item.to_string()];
    item["tool"] = json!("fixture-only");
    item["command"] = json!("uptime");
    lines.push(item.to_string());
    item["error"] = json!("password=fixture-only");
    lines.push(item.to_string());
    fs::write(db.0.join("audit.jsonl"), lines.join("\n")).unwrap();
    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.events.len(), 2);
    assert!(snapshot.events.iter().all(|e| !e.success && e.command.is_none() && e.server_name.is_none()));
    assert_eq!(snapshot.events[0].tool.as_deref(), Some("unknown"));
    assert_eq!(snapshot.events[1].tool.as_deref(), Some("exec_command"));
    assert!(!serde_json::to_string(&snapshot).unwrap().contains("fixture-only"));
}

#[test]
fn explicit_credential_markers_are_checked_before_writing_or_shortening_text() {
    let (_dir, db) = store();
    let log = db.audit();
    let markers = ["sha256:", "Private Key", "Password=", "passPhrase=", "TOKEN=",
        "API_KEY=", "Api-Key=", "Authorization:"];
    let mut history = vec![row(0, "token 使用说明")];
    for marker in markers {
        let text = format!("{marker}fixture-only");
        let target = Target::from(&profile(&text));
        log.record(&target, Action::Fill(&text), false);
        history.push(row(1, &format!("{}{text}", "界".repeat(400))));
    }
    let rows = records(&db);
    assert_eq!(rows.len(), markers.len());
    assert!(rows.iter().all(|e| e.server_name.is_none() && e.snippet_name.is_none()));
    assert!(!fs::read_to_string(db.0.join("audit.jsonl")).unwrap().contains("fixture-only"));
    fs::write(db.0.join("audit.jsonl.1"), history.join("\n")).unwrap();
    let snapshot = log.read().unwrap();
    assert_eq!(snapshot.events.len(), markers.len() + 1);
    assert_eq!(snapshot.events.last().unwrap().summary, "token 使用说明");
}

#[test]
fn failed_operations_and_io_errors_do_not_echo_input_or_failed_paths() {
    let (_dir, db) = store();
    let mut p = profile("示例");
    p.username.clear();
    p.key_path = Some("/fixture-only/unused".into());
    p.fingerprint = Some("SHA256:fixture-only".into());
    assert!(db.save(p).is_err());
    let log = db.audit();
    let target = Target::lookup(&db, "password=fixture-only");
    log.record(&target, Action::Mcp {
        tool: "exec_command", command: Some("uptime token=fixture-only"),
        duration: Duration::from_millis(u64::MAX) + Duration::from_millis(1),
    }, false);
    let rows = records(&db);
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|e| !e.success));
    assert_eq!(rows[0].summary, "新增连接");
    assert_eq!(rows[1].summary, "调用只读工具");
    assert_eq!(rows[1].duration_ms, Some(u64::MAX));
    assert!(!fs::read_to_string(db.0.join("audit.jsonl")).unwrap().contains("fixture-only"));
    let root = db.0.join("fixture-only");
    fs::write(&root, "not a directory").unwrap();
    let broken = Store(root).audit();
    for err in [broken.read().err().unwrap(), broken.clear().unwrap_err()] {
        assert!(!format!("{err} {err:?}").contains("fixture-only"));
    }
}

#[test]
fn source_group_depends_on_the_exact_writer_only_and_never_rewrites_source() {
    let (_dir, db) = store();
    let sources = ["desktop", "mcp", "MCP", "", " mcp", "mcp ", "未知来源"];
    let mut lines = Vec::new();
    for source in sources {
        let mut item = fixture("读取");
        item["source"] = json!(source);
        item["category"] = json!(if source == "mcp" { "terminal" } else { "mcp" });
        item["tool"] = json!("exec_command");
        item["command"] = json!("uptime");
        lines.push(item.to_string());
    }
    fs::write(db.0.join("audit.jsonl"), lines.join("\n")).unwrap();
    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.events.len(), sources.len());
    for (event, original) in snapshot.events.iter().rev().zip(sources) {
        assert_eq!(event.source, original);
        assert_eq!(json!(event)["source"], original);
        if original == "mcp" {
            assert_eq!(event.source_key(), "mcp");
            assert_eq!(event.command.as_deref(), Some("uptime"));
        } else {
            assert_eq!(event.source_key(), "desktop");
            assert!(event.command.is_none() && event.tool.is_none());
        }
    }
}

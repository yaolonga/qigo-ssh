use ops_ssh::{
    audit::Target,
    metrics::{Alerts, History, Metric, Monitor, Snapshot, Thresholds, WEEK_MS},
    Auth, Profile, Store,
};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

const NOW: u64 = 2 * WEEK_MS;

fn profile(db: &Store, name: &str) -> Profile {
    db.save(Profile {
        id: String::new(), name: name.into(), group: String::new(), tags: vec![],
        host: "sample.invalid".into(), port: 22, username: "fake-user".into(),
        auth: Auth::Password, key_path: None, fingerprint: None, mcp: false, jump_profile_id: None,
        favorite: false, last_used_at: None,
    }).unwrap()
}

fn sample(cpu: f64) -> Snapshot {
    Snapshot { cpu, memory_used: 400, memory_total: 1000, disk_used: 50, disk_total: 100,
        load: [0.1, 0.2, 0.3], uptime: 42 }
}

fn block(db: &Store, id: &str) -> PathBuf {
    let hex: String = id.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
    db.0.join("metrics-history").join(hex).join("samples/0.json")
}

#[test]
fn round_trip_keeps_only_sample_fields_and_full_statistics() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let p = profile(&db, "虚构主机");
    let mut history = History::default();
    for (i, value) in [20., 70., 30.].into_iter().enumerate() {
        history.append(&db, &p.id, NOW + i as u64, &sample(value)).unwrap();
    }
    let rows: Value = serde_json::from_slice(&fs::read(block(&db, &p.id)).unwrap()).unwrap();
    assert_eq!(rows[0], json!({"timestamp":NOW, "snapshot":{
        "cpu":20.0, "memoryUsed":400, "memoryTotal":1000, "diskUsed":50, "diskTotal":100,
        "load":[0.1,0.2,0.3], "uptime":42
    }}));
    let trend = History::default().query(&db, &p.id, 1, NOW+2).unwrap();
    assert_eq!(trend.count, 3);
    let [cpu, memory, disk] = trend.series.unwrap();
    assert_eq!((cpu.peak, cpu.mean, cpu.latest), (70., 40., 30.));
    assert_eq!((memory.latest, disk.latest), (40., 50.));
}

#[test]
fn windows_include_both_endpoints_but_not_future_or_older_rows() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut history = History::default();
    for hours in [1, 24, 168] {
        let id = hours.to_string();
        let start = NOW - u64::from(hours) * 3_600_000;
        for t in [start-1, start, NOW] {
            history.append(&db, &id, t, &sample(40.)).unwrap();
        }
        let trend = history.query(&db, &id, hours, NOW).unwrap();
        assert_eq!((trend.start, trend.end, trend.count), (start, NOW, 2));
        assert_eq!(trend.series.unwrap()[0].points, vec![(start, 40.), (NOW, 40.)]);
        assert_eq!(history.query(&db, &id, hours, NOW-1).unwrap().end, NOW-1);
        assert!(history.query(&db, &id, hours, start-2).unwrap().series.is_none());
    }
    for hours in [0, 2, 169] { assert!(history.query(&db, "id", hours, NOW).is_err()); }
    history.append(&db, "early", 0, &sample(1.)).unwrap();
    assert_eq!(history.query(&db, "early", 168, 0).unwrap().count, 1);
}

#[test]
fn expired_samples_removed_from_disk_and_clock_rollback_does_not_overwrite() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut history = History::default();
    for t in [1, 2, WEEK_MS+2] { history.append(&db, "id", t, &sample(1.)).unwrap(); }
    let path = block(&db, "id");
    let before = fs::read(&path).unwrap();
    let rows: Vec<Value> = serde_json::from_slice(&before).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["timestamp"], 2);
    assert!(history.append(&db, "id", 3, &sample(1.)).is_err());
    assert!(history.append(&db, "id", NOW, &sample(f64::NAN)).is_err());
    assert_eq!(before, fs::read(path).unwrap());
}

#[test]
fn delete_only_cleans_target_and_referenced_profile_is_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let a = profile(&db, "跳板");
    let mut b = profile(&db, "目标");
    b.jump_profile_id = Some(a.id.clone());
    db.save(b.clone()).unwrap();
    let mut history = History::default();
    for p in [&a, &b] { history.append(&db, &p.id, NOW, &sample(1.)).unwrap(); }
    assert!(db.delete(&a.id).is_err());
    db.delete(&b.id).unwrap();
    assert!(!block(&db, &b.id).exists());
    assert_eq!(history.query(&db, &b.id, 1, NOW).unwrap().count, 0);
    assert_eq!(history.query(&db, &a.id, 1, NOW).unwrap().count, 1);
    db.delete(&a.id).unwrap();
    assert!(!block(&db, &a.id).exists());
}

#[test]
fn malformed_or_oversized_history_requires_explicit_reset() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let p = profile(&db, "模拟");
    let path = block(&db, &p.id);
    let mut h = History::default();
    h.append(&db, &p.id, NOW, &sample(5.)).unwrap();
    let ok = fs::read_to_string(&path).unwrap();
    for bad in ["{".into(), "[]".into(), "[[]]".into(), " ".repeat(524289),
        ok.replace("5.0", "101.0"), ok.replace("400", "1001"),
        ok.replace("\"cpu\":", "\"extra\":1,\"cpu\":"), ok.replace("\"cpu\":", "\"cpu\":1,\"cpu\":")] {
        fs::write(&path, &bad).unwrap();
        assert!(h.query(&db, &p.id, 1, NOW).unwrap_err().contains("保留"));
        assert!(h.append(&db, &p.id, NOW, &sample(5.)).is_err());
        assert!(db.delete(&p.id).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), bad);
    }
    db.clear_history(&p.id).unwrap();
    assert_eq!(h.query(&db, &p.id, 1, NOW).unwrap().count, 0);
    h.append(&db, &p.id, NOW, &sample(7.)).unwrap();
    assert_eq!(h.query(&db, &p.id, 1, NOW).unwrap().count, 1);
}

#[test]
fn defaults_limits_disabled_values_and_reopened_settings_are_validated() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut t = db.thresholds().unwrap();
    assert_eq!(t, Thresholds::default());
    assert!(t.cpu.enabled && t.cpu.percent == 90);
    t.cpu.percent = 1;
    t.memory.percent = 100;
    t.disk.enabled = false;
    db.save_thresholds(t).unwrap();
    for bad in [0, 101, 255] {
        let mut invalid = t;
        invalid.disk.percent = bad;
        assert!(db.save_thresholds(invalid).is_err());
    }
    assert_eq!(Store(dir.path().into()).thresholds().unwrap(), t);
    let path = db.0.join("metrics-settings.json");
    let ok = fs::read_to_string(&path).unwrap();
    for bad in ["{}".into(), ok.replace("100", "90.5"), ok.replace("100", "101"), ok.replace("100", "0")] {
        fs::write(&path, &bad).unwrap();
        assert!(db.thresholds().is_err());
        assert!(db.save_thresholds(t).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), bad);
    }
    db.reset_thresholds().unwrap();
    assert_eq!(db.thresholds().unwrap(), Thresholds::default());
}

#[test]
fn alerts_change_once_per_crossing_and_are_independent_and_strict() {
    let mut t = Thresholds::default();
    let mut alerts = Alerts::default();
    assert!(alerts.observe(t, &sample(90.)).unwrap().is_empty());
    let mut s = sample(90.1);
    s.memory_used = 990;
    s.disk_used = 91;
    let events = alerts.observe(t, &s).unwrap();
    assert_eq!(events.iter().map(|e| e.metric).collect::<Vec<_>>(), [Metric::Cpu, Metric::Memory, Metric::Disk]);
    assert!(events.iter().all(|e| e.high && e.threshold == 90));
    s.cpu = 99.;
    assert!(alerts.observe(t, &s).unwrap().is_empty());
    t.cpu.percent = 100;
    t.disk.enabled = false;
    let recovery = alerts.observe(t, &s).unwrap();
    assert_eq!(recovery.len(), 1);
    assert!(!recovery[0].high && recovery[0].metric == Metric::Cpu);
    s.memory_used = 900;
    assert_eq!(alerts.observe(t, &s).unwrap()[0].metric, Metric::Memory);
    assert!(alerts.observe(t, &s).unwrap().is_empty());
    t.disk.enabled = true;
    assert!(alerts.observe(t, &s).unwrap()[0].high);
    t.cpu.percent = 0;
    assert!(alerts.observe(t, &s).is_err());
}

#[test]
fn history_failure_keeps_live_reading_and_records_only_real_transitions() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let p = profile(&db, "测试连接");
    let target = Target::from(&p);
    fs::write(db.0.join("metrics-history"), b"blocked").unwrap();
    let mut monitor = Monitor::default();
    for (i, cpu) in [95., 96., 90., 50.].into_iter().enumerate() {
        let r = monitor.record(&db, &p.id, &target, NOW+i as u64, sample(cpu));
        assert_eq!(r.snapshot.cpu, cpu);
        assert_eq!(r.high, [i < 2, false, false]);
        assert_eq!(r.changes.len(), usize::from(i == 0 || i == 2));
        assert!(r.history_error.is_some());
    }
    let events: Vec<_> = db.audit().read().unwrap().events.into_iter().filter(|e| e.category=="metrics").collect();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].action, "recovered");
    assert_eq!(events[1].action, "high");
    assert!(events[1].summary.contains("95.00%"));
    for e in events {
        assert_eq!(e.server_name.as_deref(), Some("测试连接"));
        assert!(e.server_id.is_none() && e.command.is_none() && e.tool.is_none());
        assert!(e.summary.contains("CPU") && e.summary.contains("阈值 90%"));
        let text = serde_json::to_string(&e).unwrap();
        for s in ["fake-user", "sample.invalid", "load", "uptime", &p.id] { assert!(!text.contains(s)); }
    }
}

#[test]
fn broken_settings_do_not_interrupt_history_or_emit_spurious_recoveries() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let p = profile(&db, "测试连接");
    let mut monitor = Monitor::default();
    let target = Target::from(&p);
    monitor.record(&db, &p.id, &target, NOW, sample(95.));
    fs::write(db.0.join("metrics-settings.json"), b"broken").unwrap();
    let r = monitor.record(&db, &p.id, &target, NOW+1, sample(50.));
    assert!(r.changes.is_empty() && r.alert_error.is_some() && r.history_error.is_none());
    db.reset_thresholds().unwrap();
    let r = monitor.record(&db, &p.id, &target, NOW+2, sample(50.));
    assert_eq!(r.changes.len(), 1);
    assert!(!r.changes[0].high);
    assert_eq!(monitor.history.query(&db, &p.id, 1, NOW+2).unwrap().count, 3);
}

#[test]
fn legacy_ids_and_v1_backup_are_isolated_from_history_and_settings() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let id = format!("../{}", "A".repeat(122));
    fs::write(db.file(), json!([{"id":id,"name":"旧连接","host":"old.invalid",
        "port":22,"username":"fake","auth":"password"}]).to_string()).unwrap();
    let original = fs::read(db.file()).unwrap();
    let path = db.0.join("copy.json");
    let mut h = History::default();
    assert_eq!(h.query(&db, &id, 1, NOW).unwrap().count, 0);
    h.append(&db, &id, NOW, &sample(88.)).unwrap();
    db.save_thresholds(Thresholds::default()).unwrap();
    assert_eq!(db.export_backup(&path).unwrap(), 1);
    assert_eq!(fs::read(db.file()).unwrap(), original);
    let backup: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(backup, json!({"version":1,"servers":db.list().unwrap()}));
    let fresh = Store(dir.path().join("fresh"));
    fresh.import_backup(&path).unwrap();
    assert_eq!(h.query(&fresh, &id, 1, NOW).unwrap().count, 0);
    assert!(!fresh.0.join("metrics-settings.json").exists());
    assert!(fresh.export_backup(&fresh.0.join("metrics-settings.json")).is_err());
    assert!(db.export_backup(&db.0.join("metrics-history").join("unexpected.json")).is_err());
    assert_eq!(h.query(&db, &id, 1, NOW).unwrap().count, 1);
}

#[test]
fn cached_tail_never_overwrites_damage_with_unchanged_size_and_mtime() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut history = History::default();
    history.append(&db, "fake", NOW, &sample(50.)).unwrap();
    let path = block(&db, "fake");
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    let mut damaged = fs::read(&path).unwrap();
    damaged[0] = b'?';
    fs::write(&path, &damaged).unwrap();
    fs::File::options().write(true).open(&path).unwrap().set_modified(modified).unwrap();
    assert!(history.append(&db, "fake", NOW+1, &sample(55.)).is_err());
    assert_eq!(fs::read(&path).unwrap(), damaged);
}

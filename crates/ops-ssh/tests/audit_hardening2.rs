//! Synthetic JSONL rows for the second audit-read hardening pass.
//! No fixture connects to a host or contains a real credential.
use ops_ssh::{audit::{Snapshot, LIMIT}, Store};
use serde_json::{json, Value};
use std::{fs, path::Path};
use tempfile::TempDir;

fn store() -> (TempDir, Store) {
    let root = env!("CARGO_TARGET_TMPDIR");
    fs::create_dir_all(root).unwrap();
    let dir = tempfile::tempdir_in(root).unwrap();
    let db = Store(dir.path().to_owned());
    (dir, db)
}

fn fixture(summary: &str) -> Value {
    json!({
        "timestamp": 12, "source": "desktop", "processId": 7,
        "category": "terminal", "action": "connect", "success": true,
        "summary": summary,
    })
}

fn row(timestamp: u64, summary: &str) -> String {
    let mut item = fixture(summary);
    item["timestamp"] = json!(timestamp);
    item.to_string()
}

fn summaries(snapshot: &Snapshot) -> Vec<&str> {
    snapshot.events.iter().map(|event| event.summary.as_str()).collect()
}

fn marker(prefix: &str) -> String {
    [prefix, "fixture-value"].concat()
}

#[test]
fn damaged_and_truncated_rows_are_local_and_read_is_non_mutating() {
    let (_dir, db) = store();
    let current = db.0.join("audit.jsonl");
    let old = db.0.join("audit.jsonl.1");
    let mut bytes = row(4, "current").into_bytes();
    bytes.extend_from_slice(b"\n{\"timestamp\":5,\"summary\":\n\xff\n");
    bytes.extend_from_slice(row(2, "after bad row").as_bytes());
    // A complete object without a final LF is still a valid JSONL row.
    fs::write(&current, &bytes).unwrap();
    fs::write(&old, format!("{}\n{{\"timestamp\":", row(1, "old"))).unwrap();

    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.size_bytes, bytes.len() as u64);
    assert_eq!(summaries(&snapshot), ["current", "after bad row", "old"]);
    assert_eq!(fs::read(&current).unwrap(), bytes);
    assert_eq!(fs::read_to_string(&old).unwrap(), format!("{}\n{{\"timestamp\":", row(1, "old")));
}

#[test]
fn ordinary_long_summary_truncates_at_utf8_boundary_and_long_labels_drop_whole() {
    let (_dir, db) = store();
    let summary = "界".repeat(600);
    let mut long = fixture(&summary);
    long["serverId"] = json!("id".repeat(80));
    long["serverName"] = json!("名".repeat(80));
    long["fileName"] = json!("文件".repeat(600));
    long["snippetName"] = json!("片段".repeat(80));
    let mut invalid_source = fixture("bad source");
    invalid_source["source"] = json!("源".repeat(80));
    let mut invalid_category = fixture("bad category");
    invalid_category["category"] = json!("类".repeat(80));
    let mut invalid_action = fixture("bad action");
    invalid_action["action"] = json!("动".repeat(80));
    fs::write(db.0.join("audit.jsonl"), [long.to_string(), invalid_source.to_string(),
        invalid_category.to_string(), invalid_action.to_string()].join("\n")).unwrap();

    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.events.len(), 1);
    let mut expected = summary[..summary.floor_char_boundary(1024 - '…'.len_utf8())].to_owned();
    expected.push('…');
    let event = &snapshot.events[0];
    assert_eq!(event.summary, expected);
    assert!(event.server_id.is_none() && event.server_name.is_none());
    assert!(event.file_name.is_none() && event.snippet_name.is_none());
}

#[test]
fn abnormal_timestamps_are_skipped_while_valid_extremes_and_rollback_survive() {
    let (_dir, db) = store();
    let mut rows = vec![row(0, "epoch"), row(8_640_000_000_000_000, "upper")];
    for bad in [json!(-1), json!(0.5), json!(true), json!(null), json!("12"),
                json!(u64::MAX), json!(8_640_000_000_000_001u64)] {
        let mut item = fixture("bad timestamp");
        item["timestamp"] = bad;
        rows.push(item.to_string());
    }
    rows.push(row(1, "rollback"));
    fs::write(db.0.join("audit.jsonl"), rows.join("\n")).unwrap();
    assert_eq!(summaries(&db.audit().read().unwrap()), ["upper", "rollback", "epoch"]);
}

#[test]
fn sensitive_optional_fields_are_omitted_and_sensitive_rows_are_rejected() {
    let (_dir, db) = store();
    let mut optional = fixture("safe summary");
    optional["serverId"] = json!(marker("password="));
    optional["serverName"] = json!(marker("private key "));
    optional["fileName"] = json!(marker("token="));
    optional["snippetName"] = json!(marker("api-key="));
    let mut sensitive_summary = fixture(&marker("secret:"));
    sensitive_summary["timestamp"] = json!(2);
    let mut mcp = fixture("调用只读工具");
    mcp["timestamp"] = json!(3);
    mcp["source"] = json!("mcp");
    mcp["category"] = json!("mcp");
    mcp["action"] = json!("call");
    mcp["tool"] = json!("exec_command");
    mcp["command"] = json!(marker("password="));
    fs::write(db.0.join("audit.jsonl"), [optional.to_string(), sensitive_summary.to_string(),
        mcp.to_string()].join("\n")).unwrap();

    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.events.len(), 2);
    let desktop = snapshot.events.iter().find(|event| event.summary == "safe summary").unwrap();
    assert!(desktop.server_id.is_none() && desktop.server_name.is_none());
    assert!(desktop.file_name.is_none() && desktop.snippet_name.is_none());
    let mcp = snapshot.events.iter().find(|event| event.source == "mcp").unwrap();
    assert_eq!(mcp.tool.as_deref(), Some("exec_command"));
    assert!(mcp.command.is_none());
    assert!(!serde_json::to_string(&snapshot).unwrap().contains("fixture-value"));
}

#[test]
fn empty_current_file_and_mixed_legacy_rows_do_not_hide_each_other() {
    let (_dir, db) = store();
    let current = db.0.join("audit.jsonl");
    let old = db.0.join("audit.jsonl.1");
    fs::write(&current, []).unwrap();
    let mut current_version = fixture("current version");
    current_version["timestamp"] = json!(9);
    current_version["source"] = json!("mcp");
    current_version["category"] = json!("mcp");
    current_version["action"] = json!("call");
    current_version["tool"] = json!("list_files");
    current_version["durationMs"] = json!(17);
    let mut legacy_version = fixture("legacy version");
    legacy_version["timestamp"] = json!(8);
    let mut future_row = fixture("unknown future field");
    future_row["timestamp"] = json!(7);
    future_row["newField"] = json!("ignored");
    fs::write(&old, [current_version.to_string(), legacy_version.to_string(),
        future_row.to_string()].join("\n")).unwrap();

    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.size_bytes, 0);
    assert_eq!(Path::new(&snapshot.path), current.as_path());
    assert_eq!(summaries(&snapshot), ["current version", "legacy version"]);
    assert_eq!(snapshot.events[0].tool.as_deref(), Some("list_files"));
    assert_eq!(snapshot.events[0].duration_ms, Some(17));
}

#[test]
fn duplicate_fields_cannot_bypass_row_validation_or_redaction() {
    let (_dir, db) = store();
    let safe = row(3, "safe");
    let first = fixture("first").to_string();
    let duplicate = format!(
        "{},\"summary\":{} }}",
        &first[..first.len() - 1], serde_json::to_string(&marker("password=")).unwrap(),
    );
    fs::write(db.0.join("audit.jsonl"), [safe, duplicate].join("\n")).unwrap();
    let snapshot = db.audit().read().unwrap();
    assert_eq!(summaries(&snapshot), ["safe"]);
}

#[test]
fn read_does_not_create_a_new_event_or_rotate_generations() {
    let (_dir, db) = store();
    let current = db.0.join("audit.jsonl");
    fs::write(&current, row(1, "fixture")).unwrap();
    let before = fs::read(&current).unwrap();
    let _ = db.audit().read().unwrap();
    assert_eq!(fs::read(&current).unwrap(), before);
    assert!(!db.0.join("audit.jsonl.1").exists());
    assert!(before.len() < LIMIT as usize);
}

use ops_ssh::{SnippetDraft, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;
use uuid::Uuid;

fn draft() -> SnippetDraft {
    SnippetDraft {
        id: String::new(),
        name: "查看磁盘".into(),
        command: "  df -h  ".into(),
        description: "文件系统容量".into(),
    }
}

#[test]
fn create_reopen_update_and_delete_preserve_other_rows() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("data");
    let db = Store(root.clone());
    let path = root.join("snippets.json");
    assert!(db.list_snippets().unwrap().is_empty());
    assert!(!path.exists());

    let first = db.save_snippet(draft()).unwrap();
    let second = db.save_snippet(SnippetDraft {
        name: "系统负载".into(),
        command: "uptime".into(),
        description: String::new(),
        ..draft()
    }).unwrap();
    assert!(Uuid::parse_str(&first.id).is_ok());
    assert_ne!(first.id, second.id);
    assert_eq!(first.command, "  df -h  ");
    assert!(first.updated_at > 0);
    let reopened = Store(root);
    assert_eq!(reopened.list_snippets().unwrap(), [first.clone(), second.clone()]);
    assert!(!db.file().exists());

    // Use an older timestamp on disk so the test does not depend on clock resolution.
    let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(data[0]["updatedAt"], first.updated_at);
    data[0]["updatedAt"] = json!(1);
    fs::write(&path, serde_json::to_vec(&data).unwrap()).unwrap();
    let edited = reopened.save_snippet(SnippetDraft {
        id: first.id.clone(),
        name: "当前目录".into(),
        command: "pwd".into(),
        description: "只读".into(),
    }).unwrap();
    assert_eq!(edited.id, first.id);
    assert_eq!(edited.name, "当前目录");
    assert_eq!(edited.command, "pwd");
    assert_eq!(edited.description, "只读");
    assert!(edited.updated_at > 1);
    assert_eq!(db.list_snippets().unwrap(), [edited, second.clone()]);
    db.delete_snippet(&first.id).unwrap();
    assert_eq!(reopened.list_snippets().unwrap(), [second.clone()]);
    db.delete_snippet(&second.id).unwrap();
    assert!(reopened.list_snippets().unwrap().is_empty());
}

#[test]
fn connection_files_and_backups_are_independent() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("snippets.json");
    assert!(db.export_backup(&path).is_err());
    assert!(!path.exists());
    fs::write(db.file(), b"[ ]\n").unwrap();
    let saved = db.save_snippet(draft()).unwrap();
    let backup = dir.path().join("backup.json");
    db.export_backup(&backup).unwrap();
    let data: Value = serde_json::from_slice(&fs::read(&backup).unwrap()).unwrap();
    assert_eq!(data, json!({"version":1,"servers":[]}));
    db.import_backup(&backup).unwrap();
    assert_eq!(db.list_snippets().unwrap(), [saved.clone()]);
    db.delete_snippet(&saved.id).unwrap();
    assert_eq!(fs::read(db.file()).unwrap(), b"[ ]\n");
}

#[test]
fn blank_and_overlong_fields_are_rejected_at_utf8_byte_limits() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let saved = db.save_snippet(SnippetDraft {
        name: "名".repeat(42) + "ab",
        command: "x".repeat(4096),
        description: "y".repeat(1024),
        ..draft()
    }).unwrap();
    for blank in ["", "   ", "\u{3000}"] {
        assert!(db.save_snippet(SnippetDraft { name: blank.into(), ..draft() }).is_err());
        assert!(db.save_snippet(SnippetDraft { command: blank.into(), ..draft() }).is_err());
    }
    for invalid in [
        SnippetDraft { name: "名".repeat(43), ..draft() },
        SnippetDraft { command: "x".repeat(4097), ..draft() },
        SnippetDraft { description: "y".repeat(1025), ..draft() },
    ] {
        assert!(db.save_snippet(invalid).is_err());
    }
    assert_eq!(db.list_snippets().unwrap(), [saved]);
}

#[test]
fn control_characters_and_line_separators_are_not_trimmed_or_joined() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    for c in ['\r', '\n', '\t', '\0', '\u{1b}', '\u{7f}', '\u{85}', '\u{9b}',
              '\u{2028}', '\u{2029}', '\u{202e}', '\u{2066}'] {
        assert!(db.save_snippet(SnippetDraft { name: format!("名称{c}"), ..draft() }).is_err());
        assert!(db.save_snippet(SnippetDraft { command: format!("pwd{c}"), ..draft() }).is_err());
        assert!(db.save_snippet(SnippetDraft { description: format!("{c}说明"), ..draft() }).is_err());
    }
    assert!(!dir.path().join("snippets.json").exists());
}

#[test]
fn missing_id_cannot_delete_or_upsert() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("snippets.json");
    let id = Uuid::new_v4().to_string();
    assert_eq!(db.delete_snippet(&id).unwrap_err(), "片段不存在");
    assert!(!path.exists());
    db.save_snippet(draft()).unwrap();
    let before = fs::read(&path).unwrap();
    assert_eq!(db.delete_snippet(&id).unwrap_err(), "片段不存在");
    assert_eq!(db.save_snippet(SnippetDraft { id, ..draft() }).unwrap_err(), "片段不存在");
    assert_eq!(fs::read(&path).unwrap(), before);
}

#[test]
fn malformed_and_semantically_invalid_files_block_all_mutations() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("snippets.json");
    let saved = db.save_snippet(draft()).unwrap();
    let mut cases = vec![
        vec![], vec![0xff], b"[{".to_vec(), b"{}".to_vec(),
        json!([saved, saved]).to_string().into_bytes(),
        json!([[saved.id, saved.name, saved.command, saved.description, saved.updated_at]])
            .to_string().into_bytes(),
        json!([saved]).to_string().replace("\"name\":", "\"name\":\"x\",\"name\":").into_bytes(),
    ];
    for (field, bad) in [
        ("id", json!("invalid")), ("name", json!(" ")), ("command", json!("pwd\nuptime")),
        ("description", json!("\u{1b}")), ("updatedAt", json!(0)), ("updatedAt", json!(u64::MAX)),
        ("unknown", json!(true)),
    ] {
        let mut data = json!([saved, saved]);
        data[1]["id"] = json!(Uuid::new_v4().to_string());
        data[1][field] = bad;
        cases.push(data.to_string().into_bytes());
    }
    for bytes in cases {
        fs::write(&path, &bytes).unwrap();
        assert!(db.list_snippets().is_err());
        assert!(db.save_snippet(draft()).is_err());
        assert!(db.save_snippet(SnippetDraft { id: saved.id.clone(), ..draft() }).is_err());
        assert!(db.delete_snippet(&saved.id).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}

#[test]
fn oversized_input_and_output_leave_original_bytes_intact() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("snippets.json");
    let mut bytes = b"[]".to_vec();
    bytes.resize(2 * 1024 * 1024, b' ');
    fs::write(&path, &bytes).unwrap();
    assert!(db.list_snippets().unwrap().is_empty());
    bytes.push(b' ');
    fs::write(&path, &bytes).unwrap();
    assert!(db.save_snippet(draft()).unwrap_err().contains("2 MiB"));
    assert_eq!(fs::read(&path).unwrap(), bytes);

    // Compact input fits, but re-encoding the collection with indentation would overflow.
    let rows: Vec<_> = (0..500).map(|_| json!({
        "id": Uuid::new_v4().to_string(), "name": "x", "command": "x".repeat(4060),
        "description": "", "updatedAt": 1
    })).collect();
    let compact = serde_json::to_vec(&rows).unwrap();
    fs::write(&path, &compact).unwrap();
    assert_eq!(db.list_snippets().unwrap().len(), 500);
    assert!(db.save_snippet(draft()).unwrap_err().contains("2 MiB"));
    assert_eq!(fs::read(&path).unwrap(), compact);
}

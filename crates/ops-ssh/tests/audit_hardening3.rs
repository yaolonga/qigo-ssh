//! Read synthetic JSONL generations through the public snapshot API.
use ops_ssh::{audit::{Event, LIMIT}, Store};
use serde_json::{json, Value};
use std::fs;

fn row(summary: &str) -> Value {
    json!({
        "timestamp": 42, "source": "desktop", "processId": 7,
        "category": "terminal", "action": "connect", "success": true,
        "summary": summary,
    })
}

fn read(current: impl AsRef<[u8]>, old: impl AsRef<[u8]>) -> Vec<Event> {
    let root = env!("CARGO_TARGET_TMPDIR");
    fs::create_dir_all(root).unwrap();
    let dir = tempfile::tempdir_in(root).unwrap();
    let db = Store(dir.path().to_owned());
    let files = [
        (db.0.join("audit.jsonl"), current.as_ref()),
        (db.0.join("audit.jsonl.1"), old.as_ref()),
    ];
    for (path, bytes) in &files {
        fs::write(path, bytes).unwrap();
    }
    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.size_bytes, current.as_ref().len() as u64);
    for (path, bytes) in files {
        assert!(fs::read(path).unwrap() == bytes);
    }
    snapshot.events
}

fn summaries(events: &[Event]) -> Vec<&str> {
    events.iter().map(|e| e.summary.as_str()).collect()
}

#[test]
fn format_controls_reject_required_text_and_only_remove_affected_labels() {
    let controls = ['\u{00ad}', '\u{034f}', '\u{180e}', '\u{e0001}'].into_iter()
        .chain('\u{2061}'..='\u{2064}')
        .chain('\u{206a}'..='\u{206f}')
        .chain('\u{fff9}'..='\u{fffb}')
        .chain('\u{1d173}'..='\u{1d17a}')
        .chain('\u{e0020}'..='\u{e007f}');
    let mut required = Vec::new();
    let mut optional = Vec::new();
    for c in controls {
        for key in ["source", "category", "action", "summary"] {
            let mut bad = row("bad");
            bad[key] = json!(format!("左{c}右"));
            required.push(bad.to_string());
        }
        let mut item = row("保留");
        item["serverId"] = json!("kept");
        for key in ["serverName", "snippetName", "fileName"] {
            item[key] = json!(format!("left{c}right"));
        }
        optional.push(item.to_string());
    }
    let events = read(required.join("\n"), optional.join("\n"));
    assert_eq!(events.len(), optional.len());
    for e in events {
        assert_eq!(e.server_id.as_deref(), Some("kept"));
        assert!(e.server_name.is_none() && e.snippet_name.is_none() && e.file_name.is_none());
    }
}

#[test]
fn joiners_and_selectors_need_content_but_preserve_the_original_spelling() {
    let mut rows = Vec::new();
    for c in ['\u{200c}', '\u{200d}', '\u{180f}'].into_iter()
        .chain('\u{180b}'..='\u{180d}')
        .chain('\u{fe00}'..='\u{fe0f}')
        .chain('\u{e0100}'..='\u{e01ef}')
    {
        for key in ["category", "action", "summary"] {
            let mut blank = row("blank");
            blank[key] = json!(format!("　{c} "));
            rows.push(blank.to_string());
        }
    }
    let text = "ᠠ\u{180b} 文\u{e0100} e\u{301} 👩\u{200d}💻 می\u{200c}روم 🛠\u{fe0f}";
    let mut good = row(text);
    good["source"] = json!("");
    good["serverId"] = json!("\u{200d}　\u{fe0f}\u{200c}");
    good["serverName"] = json!(text);
    rows.push(good.to_string());
    let events = read(rows.join("\n"), "");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].summary, text);
    assert_eq!(events[0].server_name.as_deref(), Some(text));
    assert!(events[0].server_id.is_none() && events[0].source.is_empty());
}

#[test]
fn escaped_controls_and_split_markers_are_checked_before_shortening() {
    let prefix = "x".repeat(1024);
    let template = row(&format!("{prefix}SUFFIX")).to_string();
    let mut rows = vec![
        template.replace("SUFFIX", r"\u2063"),
        template.replace("SUFFIX", r"\udb40\udc20"),
    ];
    let mut good = row("正常");
    for (key, modifier) in [
        ("serverId", "\u{200d}"), ("serverName", "\u{200c}"),
        ("snippetName", "\u{fe0f}"), ("fileName", "\u{e0100}"),
    ] {
        let marker = ["To", modifier, "KeN", "=", "fixture"].concat();
        good[key] = json!(marker);
        rows.push(template.replace("SUFFIX", &marker));
    }
    rows.push(good.to_string());
    let events = read(rows.join("\n"), "");
    assert_eq!(summaries(&events), ["正常"]);
    let e = &events[0];
    assert!(e.server_id.is_none() && e.server_name.is_none());
    assert!(e.file_name.is_none() && e.snippet_name.is_none());
}

#[test]
fn truncated_utf8_and_json_escapes_never_join_across_lines_or_generations() {
    let text = "é界🚀";
    let literal = row(text).to_string();
    let escaped = literal.replace(text, r"\u00e9\u754c\ud83d\ude80");
    let mut bytes = Vec::new();
    for complete in [&literal, &escaped] {
        // Include cuts inside every multibyte scalar, escape and surrogate pair.
        for end in 1..complete.len() {
            bytes.extend_from_slice(&complete.as_bytes()[..end]);
            bytes.extend_from_slice(b"\r\n");
        }
    }
    for broken in [r"\ud83d", r"\ude80", r"\ud83d\u0041", r"\u754"] {
        bytes.extend_from_slice(literal.replace(text, broken).as_bytes());
        bytes.push(b'\n');
    }
    bytes.extend_from_slice(format!("{literal}{escaped}\n{literal}\0\n").as_bytes());
    let cut = literal.find('🚀').unwrap() + 2;
    bytes.extend_from_slice(&literal.as_bytes()[..cut]);
    let mut current = literal.as_bytes()[cut..].to_vec();
    assert!(read(&current, &bytes).is_empty());

    current.extend_from_slice(format!("\r\n{escaped}\r\n{literal}").as_bytes());
    let events = read(current, bytes);
    assert_eq!(summaries(&events), [text, text]);
    assert_eq!(events[0], events[1]);
}

#[test]
fn escaped_duplicate_null_keys_are_invalid_but_equal_events_remain_distinct() {
    let mut base = row("same");
    base["serverId"] = Value::Null;
    base["sizeBytes"] = Value::Null;
    let valid = base.to_string();
    let object = valid.strip_suffix('}').unwrap();
    let bad_id = format!(r#"{object},"\u0073erverId":"extra"}}"#);
    let bad_size = format!(r#"{object},"size\u0042ytes":null}}"#);
    let current = format!("{valid}\n{bad_id}\n{}\n{valid}", row("current"));
    let old = format!("{valid}\n{bad_size}\n{}", row("old"));
    let events = read(current, old);
    assert_eq!(summaries(&events), ["same", "current", "same", "old", "same"]);
    assert_eq!(events[0], events[2]);
    assert_eq!(events[0], events[4]);
}

fn numeric_row(summary: &str, pid: u32, size: u64, duration: u64) -> Value {
    let mut item = row(summary);
    item["source"] = json!("mcp");
    item["category"] = json!("mcp");
    item["action"] = json!("call");
    item["tool"] = json!("list_files");
    item["processId"] = json!(pid);
    item["sizeBytes"] = json!(size);
    item["durationMs"] = json!(duration);
    item
}

#[test]
fn numeric_metadata_accepts_exact_unsigned_bounds_and_rejects_overflow_per_row() {
    let mut rows = vec![numeric_row("zero", 0, 0, 0).to_string()];
    let huge = "9".repeat(16 * 1024);
    for (key, max) in [
        ("processId", u64::from(u32::MAX)), ("sizeBytes", u64::MAX),
        ("durationMs", u64::MAX), ("timestamp", u64::MAX),
    ] {
        let mut bad = numeric_row(key, 1, 2, 3);
        bad[key] = json!("RAW");
        // Insert raw decimal tokens so the fixture itself never rounds to f64.
        let over = (u128::from(max) + 1).to_string();
        for token in [over.as_str(), huge.as_str(), "-1", "-0", "1e0", "1e9999", "0.0", "01", r#""1""#] {
            rows.push(bad.to_string().replace(r#""RAW""#, token));
        }
    }
    rows.push(numeric_row("max", u32::MAX, u64::MAX, u64::MAX).to_string());
    let events = read(rows.join("\n"), "");
    assert_eq!(summaries(&events), ["max", "zero"]);
    let max = &events[0];
    assert_eq!(max.process_id, u32::MAX);
    assert_eq!(max.size_bytes, Some(u64::MAX));
    assert_eq!(max.duration_ms, Some(u64::MAX));
    let zero = &events[1];
    assert_eq!((zero.process_id, zero.size_bytes, zero.duration_ms), (0, Some(0), Some(0)));
}

#[test]
fn budgets_count_decoded_utf8_bytes_including_supplementary_selectors() {
    let label = format!("{}文\u{e0100}", "x".repeat(121));
    let long = format!("{}文\u{e0100}", "y".repeat(1017));
    assert_eq!((label.len(), long.len()), (128, 1024));
    let encode = |item: &Value| item.to_string().replace("文\u{e0100}", r"\u6587\udb40\udd00");
    let mut exact = row(&long);
    for key in ["source", "category", "action", "serverId", "serverName", "snippetName"] {
        exact[key] = json!(label);
    }
    exact["fileName"] = json!(long);
    let mut rows = vec![encode(&exact)];
    for key in ["source", "category", "action"] {
        let mut bad = exact.clone();
        bad[key] = json!(format!("{label}x"));
        rows.push(encode(&bad));
    }
    let mut over = exact;
    for key in ["serverId", "serverName", "snippetName"] {
        over[key] = json!(format!("{label}x"));
    }
    over["fileName"] = json!(format!("{long}x"));
    over["summary"] = json!(format!("{long}x"));
    rows.push(encode(&over));
    let events = read(rows.join("\n"), "");
    assert_eq!(events.len(), 2);
    let exact = &events[1];
    for value in [&exact.source, &exact.category, &exact.action] {
        assert_eq!(value, &label);
    }
    for value in [&exact.server_id, &exact.server_name, &exact.snippet_name] {
        assert_eq!(value.as_ref(), Some(&label));
    }
    assert_eq!(exact.file_name.as_ref(), Some(&long));
    assert_eq!(exact.summary, long);
    let over = &events[0];
    assert_eq!(over.summary, format!("{}文…", "y".repeat(1017)));
    assert!(over.server_id.is_none() && over.server_name.is_none());
    assert!(over.file_name.is_none() && over.snippet_name.is_none());
}

#[test]
fn one_extra_byte_can_exclude_an_entire_unterminated_generation() {
    // Leading JSON whitespace is part of the record even if its suffix parses alone.
    let valid = row("full window").to_string();
    let mut data = " ".repeat(LIMIT as usize - valid.len());
    data.push_str(&valid);
    assert_eq!(data.len() as u64, LIMIT);
    assert_eq!(summaries(&read(&data, "")), ["full window"]);
    data.push(' ');
    assert!(read(&data, "").is_empty());
    assert_eq!(summaries(&read(row("other").to_string(), &data)), ["other"]);
    data.replace_range(..1, "\n");
    assert_eq!(summaries(&read("", data)), ["full window"]);
}

#[test]
fn modifiers_cannot_turn_a_near_match_into_an_mcp_source_tool_or_command() {
    let mut call = numeric_row("allowed", 7, 0, 5);
    call["tool"] = json!("exec_command");
    call["command"] = json!("uptime");
    let mut rows = vec![call.to_string()];
    for (key, value) in [
        ("source", "m\u{200d}cp"), ("tool", "exec_\u{fe0f}command"),
        ("command", "up\u{200c}time"),
    ] {
        let mut modified = call.clone();
        modified[key] = json!(value);
        modified["summary"] = json!(key);
        rows.push(modified.to_string());
    }
    let events = read(rows.join("\n"), "");
    assert_eq!(summaries(&events), ["command", "tool", "source", "allowed"]);
    assert!(events[..3].iter().all(|e| e.command.is_none()));
    assert_eq!(events[0].tool.as_deref(), Some("exec_command"));
    assert_eq!(events[1].tool.as_deref(), Some("unknown"));
    let desktop = &events[2];
    assert_eq!(desktop.source, "m\u{200d}cp");
    assert_eq!(desktop.source_key(), "desktop");
    assert!(desktop.tool.is_none() && desktop.duration_ms.is_none());
    assert_eq!(events[3].command.as_deref(), Some("uptime"));
}

#[test]
fn legacy_batch_exceptions_require_exact_actions_and_still_check_the_tail() {
    let suffix = "👩\u{200d}💻";
    let long = format!("{}{suffix}", "a".repeat(64 * 1024 + 1 - suffix.len()));
    let mut import = row(&long);
    import["category"] = json!("config");
    import["action"] = json!("importSshConfig");
    let mut broadcast = row("broadcast");
    broadcast["action"] = json!("broadcast");
    broadcast["serverName"] = json!(long);
    let old = format!("{import}\n{broadcast}");
    let mut rows = Vec::new();
    let unsafe_tail = format!("{long}\u{034f}");
    let mut bad = import.clone();
    bad["summary"] = json!(unsafe_tail);
    rows.push(bad.to_string());
    let mut bad = broadcast.clone();
    bad["serverName"] = json!(unsafe_tail);
    rows.push(bad.to_string());
    import["action"] = json!("importSsh\u{200c}Config");
    broadcast["action"] = json!("broad\u{fe0f}cast");
    rows.extend([import.to_string(), broadcast.to_string()]);
    let events = read(rows.join("\n"), old);
    assert_eq!(events.len(), 5);
    assert!(events[0].server_name.is_none());
    assert_eq!(events[1].summary, format!("{}…", "a".repeat(1021)));
    assert!(events[2].server_name.is_none());
    assert_eq!(events[3].server_name.as_ref(), Some(&long));
    assert_eq!(events[4].summary, long);
}

//! Exercise the public snapshot reader with synthetic JSONL bytes only.
use ops_ssh::{
    audit::{AuditLog, Event, LIMIT},
    Store,
};
use serde_json::{json, Value};
use std::{fs, path::Path};
use tempfile::TempDir;

struct Fixture {
    dir: TempDir,
    log: AuditLog,
}

impl Fixture {
    fn new() -> Self {
        let root = env!("CARGO_TARGET_TMPDIR");
        fs::create_dir_all(root).unwrap();
        let dir = tempfile::tempdir_in(root).unwrap();
        let log = Store(dir.path().to_owned()).audit();
        Self { dir, log }
    }

    fn read(&self, current: impl AsRef<[u8]>, old: impl AsRef<[u8]>) -> Vec<Event> {
        let files = [
            (self.dir.path().join("audit.jsonl"), current.as_ref()),
            (self.dir.path().join("audit.jsonl.1"), old.as_ref()),
        ];
        for (path, bytes) in &files {
            fs::write(path, bytes).unwrap();
        }
        let snapshot = self.log.read().unwrap();
        assert_eq!(Path::new(&snapshot.path), files[0].0);
        assert_eq!(snapshot.size_bytes, current.as_ref().len() as u64);
        for (path, bytes) in files {
            assert!(fs::read(path).unwrap() == bytes);
        }
        snapshot.events
    }
}

fn row(summary: &str) -> Value {
    json!({
        "timestamp": 42, "source": "desktop", "processId": 7,
        "category": "terminal", "action": "connect", "success": true,
        "summary": summary,
    })
}

fn summaries(events: &[Event]) -> Vec<&str> {
    events.iter().map(|e| e.summary.as_str()).collect()
}

const LABELS: [&str; 4] = ["serverId", "serverName", "snippetName", "fileName"];
const FILLERS: [char; 5] = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{2800}'];

#[test]
fn khmer_and_hieroglyph_controls_only_invalidate_the_affected_row_or_label() {
    let mut required = Vec::new();
    let mut optional = Vec::new();
    for c in ('\u{17b4}'..='\u{17b5}').chain('\u{13430}'..='\u{1343f}') {
        let text = format!("前{c}后");
        for key in ["source", "category", "action", "summary"] {
            let mut bad = row(key);
            bad[key] = json!(text);
            required.push(bad.to_string());
        }
        let mut kept = row("保留");
        for key in LABELS {
            kept[key] = json!(text);
        }
        optional.push(kept.to_string());
    }
    let events = Fixture::new().read(required.join("\n"), optional.join("\n"));
    assert_eq!(events.len(), 18);
    for event in events {
        assert_eq!(event.summary, "保留");
        assert!(event.server_id.is_none() && event.server_name.is_none());
        assert!(event.snippet_name.is_none() && event.file_name.is_none());
    }
}

#[test]
fn escaped_controls_past_the_summary_limit_are_checked_but_literal_escapes_survive() {
    let raw = row(&format!("{}TAIL", "x".repeat(1024))).to_string();
    let bad = [r"\u17b4", r"\ud80d\udc3f"].map(|escape| raw.replace("TAIL", escape));
    let visible = concat!("界\u{17b3}\u{17b6}\u{1342f}\u{13440}", r"\u17b4\ud80d\udc3f");
    let events = Fixture::new().read(bad.join("\r\n"), row(visible).to_string());
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].summary, visible);
}

#[test]
fn fillers_cannot_supply_a_whole_field_even_in_combination_with_modifiers() {
    let mut rows = Vec::new();
    for c in FILLERS {
        let blank = format!("\u{200d}{c}　\u{e0100}");
        for key in ["category", "action", "summary"] {
            let mut bad = row(key);
            bad[key] = json!(blank);
            rows.push(bad.to_string());
        }
        let mut kept = row("正常");
        kept["source"] = json!("");
        for key in LABELS {
            kept[key] = json!(c);
        }
        rows.push(kept.to_string());
    }
    let events = Fixture::new().read(rows.join("\n"), "");
    assert_eq!(events.len(), FILLERS.len());
    for event in events {
        assert_eq!(event.summary, "正常");
        assert!(event.source.is_empty());
        assert!(event.server_id.is_none() && event.server_name.is_none());
        assert!(event.snippet_name.is_none() && event.file_name.is_none());
    }
}

#[test]
fn filler_split_markers_are_checked_before_truncation_and_in_legacy_batches() {
    let mut rows = Vec::new();
    for c in FILLERS {
        let marker = ["To", &c.to_string(), "\u{200c}KeN", "=", "fixture"].concat();
        rows.push(row(&format!("{}{marker}", "x".repeat(1024))).to_string());
        let mut batch = row("广播");
        batch["action"] = json!("broadcast");
        batch["serverId"] = json!("kept");
        batch["serverName"] = json!(format!("{}{marker}", "a".repeat(64 * 1024)));
        rows.push(batch.to_string());
    }
    let events = Fixture::new().read("", rows.join("\n"));
    assert_eq!(events.len(), FILLERS.len());
    for event in events {
        assert_eq!(event.server_id.as_deref(), Some("kept"));
        assert!(event.server_name.is_none());
    }
}

#[test]
fn mixed_fillers_count_toward_declared_byte_limits_and_do_not_rewrite_names() {
    let mut rows = Vec::new();
    for c in FILLERS {
        let short = format!("{}{c}", "x".repeat(125));
        let long = format!("{}{c}", "y".repeat(1021));
        assert_eq!((short.len(), long.len()), (128, 1024));
        let mut item = row(&long);
        item["source"] = json!(format!("m{c}cp"));
        item["serverId"] = json!(short);
        item["serverName"] = json!(format!("{short}z"));
        item["fileName"] = json!(long);
        rows.push(item.to_string());
        item["summary"] = json!(format!("{long}z"));
        item["fileName"] = json!(format!("{long}z"));
        rows.push(item.to_string());
        item["action"] = json!(format!("{short}z"));
        rows.push(item.to_string());
    }
    let events = Fixture::new().read(rows.join("\n"), "");
    assert_eq!(events.len(), FILLERS.len() * 2);
    for (pair, c) in events.chunks_exact(2).zip(FILLERS.into_iter().rev()) {
        let (over, exact) = (&pair[0], &pair[1]);
        assert_eq!(exact.source, format!("m{c}cp"));
        assert_eq!(exact.source_key(), "desktop");
        assert_eq!(exact.server_id.as_ref().unwrap(), &format!("{}{c}", "x".repeat(125)));
        assert!(exact.server_name.is_none());
        assert_eq!(exact.summary, format!("{}{c}", "y".repeat(1021)));
        assert_eq!(exact.file_name.as_ref(), Some(&exact.summary));
        assert_eq!(over.summary, format!("{}…", "y".repeat(1021)));
        assert!(over.file_name.is_none());
    }
}

#[test]
fn a_reader_can_go_from_populated_to_empty_to_damaged_and_back() {
    let fixture = Fixture::new();
    let valid = row("重读").to_string();
    assert_eq!(fixture.read(&valid, &valid).len(), 2);
    assert!(fixture.read("", "").is_empty());

    // CR alone and Unicode separators must not split one corrupt line into two events.
    let joined = ["\r", "\u{0085}", "\u{2028}", "\u{2029}"]
        .map(|sep| format!("{valid}{sep}{valid}"))
        .join("\n");
    let start = valid.strip_suffix('}').unwrap();
    let broken = [
        format!(r#"{start},"serverId":{{"nested":true}}}}"#),
        format!(r#"{start},"fileName":["value"]}}"#),
        format!(r#"{start},"snippetName":"\ud800"}}"#),
        format!(r#"{start},"tool":"\ud80d\ud"#),
    ]
    .join("\n");
    assert!(fixture.read(&joined, &broken).is_empty());
    let events = fixture.read(format!("{joined}\n{valid}"), format!("{broken}\r\n{valid}"));
    assert_eq!(summaries(&events), ["重读", "重读"]);
    assert_eq!(events[0], events[1]);
}

#[test]
fn crlf_crossing_the_generation_limit_only_loses_the_clipped_first_event() {
    // An extra CR near the end shifts the window past a single leading space.
    // The clipped suffix still looks like a complete JSON object.
    let mut exact = format!(" {}\n", row("首条")).into_bytes();
    let tail = format!("\n{}\n", row("末条"));
    exact.resize(LIMIT as usize - tail.len(), 0xff);
    exact.extend_from_slice(tail.as_bytes());
    let mut over = exact.clone();
    over.insert(over.len() - 1, b'\r');
    assert_eq!((exact.len() as u64, over.len() as u64), (LIMIT, LIMIT + 1));

    let fixture = Fixture::new();
    let events = fixture.read(&over, &exact);
    assert_eq!(summaries(&events), ["末条", "末条", "首条"]);
    over[0] = b'\n';
    let events = fixture.read("", &over);
    assert_eq!(summaries(&events), ["末条", "首条"]);
}

const LAST_MS: u64 = 8_640_000_000_000_000;

fn full_event() -> Value {
    json!({
        "timestamp": LAST_MS, "source": "mcp", "processId": u32::MAX,
        "category": "mcp", "action": "call", "success": false, "summary": "相同",
        "serverId": "id", "serverName": "名", "snippetName": null, "fileName": "文",
        "sizeBytes": u64::MAX, "tool": "exec_command", "command": "uptime",
        "durationMs": u64::MAX,
    })
}

#[test]
fn every_field_rejects_an_escaped_duplicate_even_when_both_values_match() {
    let event = full_event();
    let valid = event.to_string();
    let start = valid.strip_suffix('}').unwrap();
    let mut bad = Vec::new();
    for (key, value) in event.as_object().unwrap() {
        let escaped = format!(r"\u{:04x}{}", key.as_bytes()[0], &key[1..]);
        bad.push(format!(r#"{start},"{escaped}":{value}}}"#));
    }
    let rows = format!("{valid}\n{}\n{valid}", bad.join("\n"));
    let events = Fixture::new().read(rows, valid);
    assert_eq!(events.len(), 3);
    let expected: Event = serde_json::from_value(event).unwrap();
    assert!(events.iter().all(|e| e == &expected));
}

#[test]
fn adjacent_large_integers_remain_distinct_across_equal_timestamps() {
    let mut current = full_event();
    let mut old = full_event();
    let large = 1u64 << 53;
    current["sizeBytes"] = json!(large + 1);
    old["sizeBytes"] = json!(large);
    old["durationMs"] = json!(u64::MAX - 1);
    let rows = format!("{}\n{current}", full_event());
    let events = Fixture::new().read(rows, old.to_string());
    assert_eq!(events.len(), 3);
    for (event, (size, duration)) in events.iter().zip([
        (large + 1, u64::MAX), (u64::MAX, u64::MAX), (large, u64::MAX - 1),
    ]) {
        assert_eq!((event.timestamp, event.process_id), (LAST_MS, u32::MAX));
        assert_eq!((event.size_bytes, event.duration_ms), (Some(size), Some(duration)));
        let value = serde_json::to_value(event).unwrap();
        assert_eq!(value["sizeBytes"].as_u64(), Some(size));
        assert_eq!(value["durationMs"].as_u64(), Some(duration));
    }
}

#[test]
fn numeric_errors_are_not_hidden_by_discarding_non_mcp_metadata() {
    let mut desktop = full_event();
    desktop["source"] = json!("desktop");
    let mut rows = vec![desktop.to_string()];
    for (key, max) in [
        ("timestamp", LAST_MS), ("processId", u64::from(u32::MAX)),
        ("sizeBytes", u64::MAX), ("durationMs", u64::MAX),
    ] {
        let mut bad = desktop.clone();
        bad[key] = json!("RAW");
        let over = (u128::from(max) + 1).to_string();
        // Inject raw JSON numbers, including exponents that would round to zero.
        for number in [over.as_str(), "-9223372036854775809", "-1e-9999", "1e-9999", "0e+"] {
            rows.push(bad.to_string().replace(r#""RAW""#, number));
        }
    }
    rows.push(desktop.to_string());
    let events = Fixture::new().read(rows.join("\n"), "");
    assert_eq!(events.len(), 2);
    assert_eq!(events[0], events[1]);
    assert_eq!(events[0].size_bytes, Some(u64::MAX));
    assert!(events[0].duration_ms.is_none() && events[0].tool.is_none());
}

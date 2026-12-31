//! Integration coverage for the pure systemd journal JSONL parser.
//! Every fixture is local and invented. No SSH channel or host is contacted.
use ops_ssh::JournalEntry;
use serde_json::{json, Value};

const LINES: u16 = 50;
const MAX_LINE: usize = 16 * 1024;
const INVALID: &str = "日志格式异常或含控制字符，未更新";

fn row(timestamp: &str, message: &str) -> String {
    json!({
        "__REALTIME_TIMESTAMP": timestamp,
        "__CURSOR": "fixture-cursor",
        "_BOOT_ID": "fixture-boot",
        "MESSAGE": message,
    }).to_string() + "\n"
}

fn rows(output: &str) -> Vec<Value> {
    JournalEntry::parse_output(output, 0, LINES).unwrap()
        .into_iter().map(|entry| json!(entry)).collect()
}

fn assert_invalid_tail(tail: &str) {
    let output = row("1000", "valid prefix") + tail;
    assert_eq!(JournalEntry::parse_output(&output, 0, LINES).unwrap_err(), INVALID);
}

#[test]
fn empty_input_is_the_only_successful_non_newline_response() {
    assert_eq!(rows(""), Vec::<Value>::new());

    let complete = row("1767225600123456", "complete");
    assert_eq!(rows(&complete)[0]["message"], "complete");
    for truncated in [complete.trim_end_matches('\n'), &complete[..complete.len() - 3]] {
        let error = JournalEntry::parse_output(truncated, 0, LINES).unwrap_err();
        assert_eq!(error, INVALID);
        assert!(!error.contains("complete"));
    }
    for blank in [" ", "\n", " \n", "\t\n", "\r\n", "\n\n"] {
        assert_eq!(JournalEntry::parse_output(blank, 0, LINES).unwrap_err(), INVALID);
        assert_invalid_tail(blank);
    }
}

#[test]
fn truncated_last_record_never_returns_the_valid_prefix() {
    let last = row("2000", "末行 🛠️ \"quoted\" \\");
    // Include a complete object missing only its LF, plus cuts inside JSON escapes.
    for (cut, _) in last.char_indices().skip(1) {
        let partial = &last[..cut];
        assert_invalid_tail(partial);
        if cut < last.len() - 1 {
            assert_invalid_tail(&format!("{partial}\n"));
        }
    }
    assert_invalid_tail(&last.replace('\n', "\r\n"));
    assert_invalid_tail(&format!("{}{}", last.trim_end(), last));
}

#[test]
fn timestamps_truncate_microseconds_before_checking_the_date_limit() {
    for (timestamp, millis) in [
        ("0", 0u64), ("999", 0), ("1000", 1), ("1999", 1),
        ("00000000000000001000", 1),
        ("8640000000000000999", 8_640_000_000_000_000),
    ] {
        assert_eq!(rows(&row(timestamp, "ok")), [json!({"timestamp":millis, "message":"ok"})]);
    }
}

#[test]
fn malformed_timestamps_fail_even_with_complete_json_and_lf() {
    assert_invalid_tail("{\"MESSAGE\":\"no time\"}\n");
    for time in [
        "", " ", " 1", "1 ", "-1", "+1", "1.0", "1e3", "1_000", "0x10", "１２３",
        "2026-12-30T12:00:00Z", "8640000000000001000", "18446744073709551615",
        "18446744073709551616", "000000000000000000001",
    ] {
        assert_invalid_tail(&row(time, "bad timestamp"));
    }
    for time in [json!(1), Value::Null, json!(false), json!(["1"])] {
        let entry = json!({"__REALTIME_TIMESTAMP":time, "MESSAGE":"not a string timestamp"});
        assert_invalid_tail(&format!("{entry}\n"));
    }
}

#[test]
fn missing_priority_and_unknown_message_levels_preserve_the_exact_text() {
    for message in ["", "unmarked", "TRACE detail", "<3> error", "task WARN", " ERRORish ", "[INFO] ready"] {
        assert_eq!(rows(&row("1000", message)), [json!({"timestamp":1, "message":message})]);
    }
}

#[test]
fn priority_is_bounded_but_never_projected_or_used_to_rewrite_the_message() {
    for priority in ["0", "1", "2", "3", "4", "5", "6", "7"] {
        let output = row_with_priority("1767225600123456", "INFO ready", json!(priority));
        assert_eq!(rows(&output), [json!({"timestamp":1767225600123u64, "message":"INFO ready"})]);
    }
    for priority in ["", "8", "09", "00", "-1", "+3", " 3", "3 ", "３", "warn"] {
        let output = row_with_priority("1767225600123456", "fixture-secret", json!(priority));
        let error = JournalEntry::parse_output(&output, 0, LINES).unwrap_err();
        assert_eq!(error, INVALID);
        assert!(!error.contains("fixture-secret"));
        if !priority.is_empty() { assert!(!error.contains(priority)); }
    }
    for priority in [json!(6), Value::Null, json!(true), json!(["3"]), json!({})] {
        assert_invalid_tail(&row_with_priority("1000", "bad priority", priority));
    }
    // Both spellings decode to PRIORITY.
    assert_invalid_tail(concat!(
        r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":"ok","PRIORITY":"2","PRIORIT\u0059":"3"}"#, "\n"
    ));
}

fn row_with_priority(timestamp: &str, message: &str, priority: Value) -> String {
    let value = json!({
        "__REALTIME_TIMESTAMP": timestamp,
        "PRIORITY": priority,
        "MESSAGE": message,
    });
    value.to_string() + "\n"
}

#[test]
fn multiline_messages_fail_but_literal_backslash_sequences_are_text() {
    for separator in ["\n", "\r", "\r\n", "\u{85}", "\u{2028}", "\u{2029}"] {
        let message = format!("INFO first{separator}ERROR second");
        assert_invalid_tail(&row("1", &message));
        assert_invalid_tail(&row("1", "placeholder").replace("placeholder", &message));
    }
    for encoded in [r"first\u000asecond", r"first\u000D\u000Asecond", r"first\u2029second"] {
        assert_invalid_tail(&row("1", "placeholder").replace("placeholder", encoded));
    }
    let literal = r"INFO first\nERROR second\r\n\u2028";
    assert_eq!(rows(&row("1", literal)), [json!({"timestamp":0, "message":literal})]);
}

#[test]
fn unicode_messages_survive_while_controls_and_invisible_formats_fail() {
    let normal = row("1767225600123456", "中文 🛠️ e\u{301}");
    assert_eq!(rows(&normal)[0]["message"], "中文 🛠️ e\u{301}");

    for control in ['\0', '\t', '\u{000b}', '\u{001b}', '\u{007f}', '\u{0085}',
                    '\u{2028}', '\u{202e}', '\u{200b}', '\u{2060}', '\u{feff}'] {
        let output = row("1767225600123456", &format!("bad{control}"));
        assert_eq!(JournalEntry::parse_output(&output, 0, LINES).unwrap_err(), INVALID);
        let escaped = format!("\\u{:04x}", u32::from(control));
        let output = row("1767225600123456", "ok")
            .replace("\"MESSAGE\":\"ok\"", &format!("\"MESSAGE\":\"bad{escaped}\""));
        assert_eq!(JournalEntry::parse_output(&output, 0, LINES).unwrap_err(), INVALID);
    }
    assert_eq!(JournalEntry::parse_output(
        &row("1767225600123456", "carriage\rreturn"), 0, LINES).unwrap_err(), INVALID);
}

#[test]
fn invisible_format_controls_are_rejected_in_decoded_keys_and_metadata_too() {
    for control in ['\u{ad}', '\u{180e}', '\u{2061}', '\u{2062}', '\u{2063}', '\u{2064}',
                    '\u{206a}', '\u{206f}', '\u{fff9}', '\u{fffb}'] {
        let escaped = format!("\\u{:04x}", u32::from(control));
        let entry = row("1000", "beforeXafter");
        assert_invalid_tail(&entry.replace('X', &control.to_string()));
        for marker in ["X", "fixture-cursor", "__CURSOR"] {
            assert_invalid_tail(&entry.replace(marker, &escaped));
        }
    }
    let escaped = row("1000", "placeholder").replace("placeholder", r" \u4e2d\ud83d\udee0\ufe0f e\u0301 ");
    assert_eq!(rows(&escaped)[0]["message"], " 中🛠️ e\u{301} ");
    for invalid in [r"\ud83d", r"\udee0", r"\ud83d\u0041"] {
        assert_invalid_tail(&row("1000", "placeholder").replace("placeholder", invalid));
    }
}

#[test]
fn line_limit_is_measured_in_utf8_bytes_and_the_boundary_is_accepted() {
    let overhead = row("1767225600123456", "文🛠️").len() - 1;
    let exact_message = "x".repeat(MAX_LINE - overhead) + "文🛠️";
    let exact = row("1767225600123456", &exact_message);
    assert_eq!(exact.len() - 1, MAX_LINE);
    assert_eq!(rows(&exact)[0]["message"], exact_message);

    // Escaping one letter increases the wire size even though the decoded text is identical.
    for oversized in [exact.replace("文", "文x"), exact.replace("文", r"\u6587")] {
        let output = row("0", "prefix") + &oversized;
        let error = JournalEntry::parse_output(&output, 0, LINES).unwrap_err();
        assert_eq!(error, "单行日志超过 16 KiB 限制");
    }
}

#[test]
fn batch_limit_includes_every_line_feed() {
    let message = "x".repeat(MAX_LINE - row("1", "").len());
    let batch = row("1", &message).repeat(64);
    assert_eq!(batch.len(), 1024 * 1024);
    assert_eq!(JournalEntry::parse_output(&batch, 0, 100).unwrap().len(), 64);
    // A single extra byte still leaves every line within the per-line limit.
    let oversized = batch.replacen('x', "xx", 1);
    assert_eq!(JournalEntry::parse_output(&oversized, 0, 100).unwrap_err(), "日志超过 1 MiB 限制");
}

#[test]
fn duplicate_rows_keep_order_and_empty_messages_are_not_dropped() {
    let first = row("1767225600123456", "same");
    let second = row("1767225600123000", "");
    let output = first.clone() + &second + &first;
    let parsed = rows(&output);
    assert_eq!(serde_json::to_value(parsed).unwrap(), json!([
        {"timestamp":1767225600123u64, "message":"same"},
        {"timestamp":1767225600123u64, "message":""},
        {"timestamp":1767225600123u64, "message":"same"},
    ]));
}

#[test]
fn requested_limit_rejects_an_extra_row_without_partial_results() {
    let output = row("1767225600123456", "duplicate").repeat(50);
    assert_eq!(rows(&output).len(), 50);
    let too_many = output + &row("1767225600123456", "hidden");
    let error = JournalEntry::parse_output(&too_many, 0, LINES).unwrap_err();
    assert_eq!(error, "日志超过请求行数");
    assert!(!error.contains("hidden"));
}

#[test]
fn nonzero_exit_codes_are_fixed_and_do_not_leak_diagnostics() {
    let output = row("1767225600123456", "private diagnostic");
    for code in [1, 124, 126, 127, 255, -1] {
        let error = JournalEntry::parse_output("", code, LINES).unwrap_err();
        for data in [output.as_str(), "private diagnostic\n"] {
            assert_eq!(JournalEntry::parse_output(data, code, LINES).unwrap_err(), error);
        }
    }
}

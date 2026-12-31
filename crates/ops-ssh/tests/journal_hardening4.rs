//! Local JSONL fixtures for the desktop snapshot and the optional Rust summary.
use ops_ssh::JournalEntry;
use serde_json::json;

const INVALID: &str = "日志格式异常或含控制字符，未更新";
const MAX_LINE: usize = 16 * 1024;
const MAX_OUTPUT: usize = 1024 * 1024;

fn row(message: &str) -> String {
    json!({"__REALTIME_TIMESTAMP":"1000", "MESSAGE":message}).to_string() + "\n"
}

// Preserve escapes and duplicate keys exactly as they arrive on the wire.
fn empty_with(fields: &str) -> String {
    format!(r#"{{"__REALTIME_TIMESTAMP":"1000","MESSAGE":"",{fields}}}"#) + "\n"
}

#[track_caller]
fn reject(data: &str, code: i32, limit: u16, expected: &str) {
    assert_eq!(JournalEntry::parse_output(data, code, limit).err().as_deref(), Some(expected));
    assert_eq!(JournalEntry::parse_folded_output(data, code, limit).err().as_deref(), Some(expected));
}

#[track_caller]
fn invalid_between_runs(bad: &str) {
    let run = row("").repeat(2);
    reject(&format!("{run}{bad}{run}"), 0, 5, INVALID);
}

#[test]
fn trusted_pid_checks_decoded_width_and_signed_process_id_ceiling() {
    for pid in [
        "2147483648", "18446744073709551616", "00000000000", "-1", r"\u002d0",
        "", "+1", " 1", "1.0", "1e3", "１", r"214748364\u0038",
    ] {
        invalid_between_runs(&empty_with(&format!(r#""_\u0050ID":"{pid}""#)));
    }
    for value in ["null", "0", "-1", "2147483647", "true"] {
        invalid_between_runs(&empty_with(&format!(r#""_PID":{value}"#)));
    }
}

#[test]
fn pid_is_checked_without_normalizing_or_exposing_the_source() {
    let mut data = String::new();
    for pid in ["0", "0000000000", "2147483647", r"214748364\u0037"] {
        data.push_str(&empty_with(&format!(r#""_PID":"{pid}","SYSLOG_PID":"fixture""#)));
    }
    let raw = JournalEntry::parse_output(&data, 0, 4).unwrap();
    assert_eq!(raw.len(), 4);
    assert!(raw.iter().all(|entry| json!(entry) == json!({"timestamp":1, "message":""})));
    let groups = JournalEntry::parse_folded_output(&data, 0, 4).unwrap();
    let counts: Vec<_> = groups.iter().map(|g| g.occurrences).collect();
    assert_eq!(counts, [1, 1, 2]);
    assert!(groups.iter().all(|g| g.lines == [""]));
    reject(&data, 0, 3, "日志超过请求行数");
}

#[test]
fn absent_output_and_empty_records_have_distinct_exit_and_count_handling() {
    for (code, error) in [
        (124, "读取日志超时，请稍后刷新"),
        (126, "远端无法执行 journalctl，请检查权限"),
        (127, "远端找不到 journalctl 命令"),
        (255, "连接已断开，请重新连接"),
    ] {
        for data in ["", &row(""), &empty_with(r#""_PID":"-1""#), "fixture diagnostic"] {
            reject(data, code, 0, error);
        }
    }
    let empty = empty_with(r#""_PID":"0""#);
    let data = empty.clone() + &row("") + &empty;
    let groups = JournalEntry::parse_folded_output(&data, 0, 3).unwrap();
    assert_eq!(groups.len(), 3);
    assert!(groups.iter().all(|g| g.lines == [""] && g.occurrences == 1));
}

#[test]
fn a_truncated_escaped_pid_cannot_complete_a_duplicate_run() {
    let last = empty_with(r#""_\u0050ID":"214748364\u0037""#);
    let run = last.repeat(2);
    for cut in last.find(r"_\u0050").unwrap()..last.len() {
        let data = format!("{run}{}", &last[..cut]);
        reject(&data, 0, 3, INVALID);
        if cut < last.len() - 1 {
            reject(&(data + "\n"), 0, 3, INVALID);
        }
    }
    let groups = JournalEntry::parse_folded_output(&(run + &last), 0, 3).unwrap();
    assert_eq!(groups[0].occurrences, 3);
}

#[test]
fn a_field_name_needs_content_even_after_json_decoding() {
    for key in [
        "", " ", "\u{3000}", "\u{115f}", "\u{1160}", "\u{3164}", "\u{ffa0}", "\u{2800}",
        r"\u180b\u180c\u180d\u180f", r"\ufe00\ufe0f", r"\udb40\udd00\udb40\uddef",
        r" \u3164\u2800\ufe0f\udb40\udd00 ",
    ] {
        invalid_between_runs(&empty_with(&format!(r#""{key}":"fixture""#)));
    }
}

#[test]
fn selectors_fillers_and_spaces_in_messages_are_data_even_when_alone() {
    for text in [
        "", "  ", "\u{115f}\u{1160}\u{3164}\u{ffa0}\u{2800}",
        "\u{180b}\u{180f}\u{fe0f}\u{e0100}", " 文\u{e01ef} ", r"\u3164",
    ] {
        let entry = json!({"__REALTIME_TIMESTAMP":"1000", "MESSAGE":text, "文\u{e0100}":"\u{3164}"});
        let data = format!("{entry}\n").repeat(2);
        let raw = JournalEntry::parse_output(&data, 0, 2).unwrap();
        assert_eq!(json!(raw)[0]["message"], text);
        let groups = JournalEntry::parse_folded_output(&data, 0, 2).unwrap();
        assert_eq!(groups[0].lines, [text]);
        assert_eq!(groups[0].occurrences, 2);
    }
}

#[track_caller]
fn independent(head: &str, next: &str) {
    let separate = row(head) + &row(next);
    let groups = JournalEntry::parse_folded_output(&separate, 0, 2).unwrap();
    assert_eq!(groups.len(), 2, "{next:?}");
    assert_eq!(groups[1].lines, [next]);
    let joined = row(&format!("{head}\r\n{next}"));
    assert_eq!(JournalEntry::parse_folded_output(&joined, 0, 1).unwrap_err(), INVALID);
}

#[test]
fn visually_empty_stack_tokens_cannot_capture_a_neighbor() {
    let trace = "Traceback (most recent call last):";
    for blank in ["\u{115f}", "\u{2800}\u{3164}", "\u{180f}\u{fe0f}\u{e0100}"] {
        independent("ERROR", &format!("    at {blank}(Native Method)"));
        independent("ERROR", &format!("    at run({blank}:1)"));
        independent("ERROR", &format!("    at {blank}:1:2"));
        independent(trace, &format!("  File \"{blank}\", line 2"));
        independent(trace, &format!("  File \"例.py\", line 2, in {blank}"));
        let head = format!("Exception in thread \"demo\" {blank}");
        independent(&head, "    at demo.run(File.java:1)");
    }
    let python = format!("{trace}\n  File \"demo.py\", line 1");
    independent(&python, "    \u{115f}()");
    independent(&python, "    demo.\u{3164}()");
}

#[test]
fn a_third_position_cannot_hide_an_invalid_or_missing_line_number() {
    for position in ["", "-1", "18446744073709551616", "000000000000000000000", "1"] {
        let file = format!("demo.js:{position}:2:3");
        independent("ERROR", &format!("    at {file}"));
        independent("ERROR", &format!("    at run ({file})"));
    }
}

#[test]
fn real_path_separators_and_unicode_names_still_allow_one_or_two_positions() {
    let lines = [
        "ERROR",
        "    at 例\u{3164}.run(文\u{e0100}.java:0)",
        "    at node:events:1:2",
        "    at http://fixture.invalid:8080/例.js:2:3",
        r"    at demo.run(C:\demo files\例.java:9)",
    ];
    let data = row(&lines.join("\n")).repeat(2);
    let groups = JournalEntry::parse_folded_output(&data, 0, 2).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].lines, lines);
    assert_eq!(groups[0].occurrences, 2);
}

#[test]
fn oversized_pid_padding_is_invalid_even_when_exactly_one_wire_line_fits() {
    let template = empty_with(r#""_PID":"@1""#);
    let data = template.replace('@', &"0".repeat(MAX_LINE + 2 - template.len()));
    assert_eq!(data.len(), MAX_LINE + 1);
    invalid_between_runs(&data);
    reject(&format!(" {data}"), 0, 1, "单行日志超过 16 KiB 限制");
}

fn padded(fields: &str, bytes_before_lf: usize) -> String {
    let mut data = empty_with(fields);
    let padding = "x".repeat(bytes_before_lf + 1 - data.len());
    data.insert_str(data.find("fixture").unwrap(), &padding);
    data
}

#[test]
fn a_duplicate_or_control_at_the_line_limit_invalidates_the_entire_run() {
    // The first key contains a literal non-BMP character. The second uses UTF-16 escapes.
    for end in [
        r#""\ud83d\udca1":"ok""#, r#""key":"\u001b""#,
        r#""key\u0085":"ok""#, r#""key":"\udb40\udc61""#,
    ] {
        let last = padded(&format!(r#""💡":"fixture",{end}"#), MAX_LINE);
        assert_eq!(last.len(), MAX_LINE + 1);
        invalid_between_runs(&last);
    }
}

#[test]
fn maximum_line_at_the_end_of_a_full_batch_counts_its_lf_and_escaped_pid() {
    let fields = r#""EXTRA":"fixture","_PID":"2147483647""#;
    let last = padded(r#""EXTRA":"fixture","_PID":"214748364\u0037""#, MAX_LINE);
    // Balance the extra byte in the last record with a shorter penultimate record.
    let mut data = padded(fields, MAX_LINE - 1).repeat(62);
    data.push_str(&padded(fields, MAX_LINE - 2));
    data.push_str(&last);
    assert_eq!(last.len(), MAX_LINE + 1);
    assert_eq!(data.len(), MAX_OUTPUT);
    let raw = JournalEntry::parse_output(&data, 0, 64).unwrap();
    assert_eq!(raw.len(), 64);
    let groups = JournalEntry::parse_folded_output(&data, 0, 64).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].occurrences, 64);
    reject(data.strip_suffix('\n').unwrap(), 0, 64, INVALID);
    reject(&format!(" {data}"), 0, 64, "日志超过 1 MiB 限制");
}

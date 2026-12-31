//! In-memory journalctl fixtures. No command, channel or real journal is used.
use ops_ssh::JournalEntry;
use serde_json::json;

const INVALID: &str = "日志格式异常或含控制字符，未更新";
const MAX_LINE: usize = 16 * 1024;

fn row(message: &str) -> String {
    json!({"__REALTIME_TIMESTAMP":"1000", "MESSAGE":message}).to_string() + "\n"
}

// Keep the wire spelling of escaped and duplicate keys intact.
fn with_fields(fields: &str) -> String {
    format!(r#"{{"__REALTIME_TIMESTAMP":"1000","MESSAGE":"same",{fields}}}"#) + "\n"
}

#[track_caller]
fn assert_error(output: &str, code: i32, limit: u16, error: &str) {
    assert_eq!(JournalEntry::parse_output(output, code, limit).err().as_deref(), Some(error));
    assert_eq!(JournalEntry::parse_folded_output(output, code, limit).err().as_deref(), Some(error));
}

#[track_caller]
fn invalid_middle(bad: &str) {
    let valid = row("same").repeat(2);
    assert_error(&format!("{valid}{bad}{valid}"), 0, 50, INVALID);
}

#[test]
fn optional_counters_use_the_full_unsigned_range_without_splitting_repeats() {
    for key in ["__MONOTONIC_TIMESTAMP", "__SEQNUM"] {
        let mut output = row("same");
        for n in ["0", "00000000000000000001", r"1844674407370955161\u0035"] {
            output.push_str(&with_fields(&format!(r#""{key}":"{n}""#)));
        }
        let raw = JournalEntry::parse_output(&output, 0, 50).unwrap();
        assert_eq!(raw.len(), 4);
        let expected = json!({"message":"same", "timestamp":1});
        assert!(raw.iter().all(|entry| json!(entry) == expected));
        let groups = JournalEntry::parse_folded_output(&output, 0, 50).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].occurrences, 4);
        assert_eq!(groups[0].lines, ["same"]);
    }
}

#[test]
fn bad_counters_cannot_hide_in_discarded_metadata() {
    for key in [r"__MONOTONIC_TIMESTAM\u0050", r"__SEQNU\u004d"] {
        for n in [
            "18446744073709551616", "000000000000000000000", "-1", r"\u002d0",
            "", " 1", "+1", "1e3", "１", "1.0",
        ] {
            invalid_middle(&with_fields(&format!(r#""{key}":"{n}""#)));
        }
    }
}

#[test]
fn escaped_timestamp_digits_obey_decoded_width_and_date_boundaries() {
    let make = |digits: &str| row("same").replace("1000", digits);
    let max = make(r"\u0030864000000000000099\u0039");
    let raw = JournalEntry::parse_output(&max, 0, 50).unwrap();
    let groups = JournalEntry::parse_folded_output(&(max + &row("same")), 0, 50).unwrap();
    assert_eq!(json!(raw)[0]["timestamp"], 8_640_000_000_000_000u64);
    assert_eq!(groups[0].first_timestamp, 8_640_000_000_000_000);
    assert_eq!(groups[0].last_timestamp, 1);
    assert_eq!(groups[0].occurrences, 2);
    for bad in [r"\u00308640000000000001000", r"\u003000000000000000001000", r"\u002d0"] {
        invalid_middle(&make(bad));
    }
}

#[test]
fn decoded_duplicate_keys_fail_even_for_identical_or_discarded_values() {
    for fields in [
        r#""MESS\u0041GE":"same""#,
        r#""__REALTIM\u0045_TIMESTAMP":"1000""#,
        r#""_PID":"1","_\u0050ID":"1""#,
        r#""__CURSOR":"a","__CURSO\u0052":"b""#,
        r#""__MONOTONIC_TIMESTAMP":"1","__MONOTONIC_TIMESTAM\u0050":"1""#,
        r#""EXTRA":"x","\u0045XTRA":"x""#,
    ] {
        invalid_middle(&with_fields(fields));
    }
}

#[test]
fn invisible_vowels_and_hieroglyph_controls_fail_in_every_decoded_field() {
    for c in ['\u{17b4}', '\u{17b5}'].into_iter().chain('\u{13430}'..='\u{1343f}') {
        let escaped: String = c.encode_utf16(&mut [0; 2]).iter()
            .map(|n| format!(r"\u{n:04x}")).collect();
        for marker in [c.to_string(), escaped] {
            invalid_middle(&row("aXb").replace('X', &marker));
            invalid_middle(&with_fields(&format!(r#""A{marker}B":"a""#)));
            invalid_middle(&with_fields(&format!(r#""_BOOT_ID":"a{marker}b""#)));
            let frame = row("ERROR\n    at run(aXb:1)").replace('X', &marker);
            assert_eq!(JournalEntry::parse_folded_output(&frame, 0, 50).unwrap_err(), INVALID);
        }
    }
}

#[test]
fn neighbors_variants_and_literal_escape_text_survive_both_projections() {
    let message = "ខ\u{17b3}\u{17b6} \u{1342f}\u{13440} 文\u{e0100} \\u17b4";
    let wire = row(message);
    let raw = JournalEntry::parse_output(&wire, 0, 50).unwrap();
    assert_eq!(json!(raw)[0]["message"], message);
    let groups = JournalEntry::parse_folded_output(&wire, 0, 50).unwrap();
    assert_eq!(groups[0].lines, [message]);
}

// An unrecognized separate record remains readable. Inside a single MESSAGE
// the same text must not be allowed to masquerade as a stack continuation.
#[track_caller]
fn assert_not_frame(head: &str, tail: &str) {
    let separate = row(head) + &row(tail);
    let groups = JournalEntry::parse_folded_output(&separate, 0, 50).unwrap();
    assert_eq!(groups.len(), 2, "{tail}");
    assert_eq!(groups[1].lines, [tail]);
    let embedded = row(&format!("{head}\r\n{tail}"));
    assert_eq!(JournalEntry::parse_folded_output(&embedded, 0, 50).unwrap_err(), INVALID);
}

#[test]
fn malformed_and_overflowing_positions_do_not_swallow_the_next_record() {
    for position in ["main.js:-1:2", "main.js::2", ":1:2", "main.js:18446744073709551616:2"] {
        assert_not_frame("ERROR", &format!("    at run ({position})"));
    }
    for n in ["-1", "+1", "18446744073709551616", "000000000000000000000"] {
        assert_not_frame("ERROR", &format!("    at run(File.java:{n})"));
        assert_not_frame("ERROR", &format!("    at main.js:1:{n}"));
        assert_not_frame("ERROR", &format!("    at main.js:{n}:1"));
        assert_not_frame("ERROR\n    at run(a:1)", &format!("    ... {n} more"));
        assert_not_frame("Traceback (most recent call last):", &format!("  File \"a\", line {n}"));
    }
}

#[test]
fn valid_positions_preserve_paths_and_recursive_frames_at_the_number_limit() {
    let max = u64::MAX;
    let frame = format!(r"    at run (C:\demo files\main.js:{max}:0)");
    let message = format!(
        "ERROR\n{frame}\n{frame}\n    at node:internal/demo:1:{max}\n    ... {max} more"
    );
    let python = format!("Traceback (most recent call last):\n  File \"例.py\", line {max}, in demo");
    for stack in [message, python] {
        let groups = JournalEntry::parse_folded_output(&row(&stack).repeat(2), 0, 50).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].occurrences, 2);
        assert_eq!(groups[0].lines.join("\n"), stack);
    }
}

#[test]
fn clocks_stay_separate_and_colons_in_paths_still_work_without_a_column() {
    assert_not_frame("ERROR", "    at 12:30:45");
    for path in [r"C:\demo files\Demo.java", "file:///demo/main.js", "node:internal/demo"] {
        let tail = format!("    at run ({path}:7)");
        let groups = JournalEntry::parse_folded_output(&(row("ERROR") + &row(&tail)), 0, 50).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].lines, ["ERROR", tail.as_str()]);
    }
}

#[test]
fn cut_thread_headers_do_not_capture_a_following_frame() {
    let frame = "    at demo.Run.main(Run.java:7)";
    for header in [
        "Exception in thread \"", "Exception in thread \"worker",
        "Exception in thread \"worker\"", "Exception in thread \"worker\"   ",
    ] {
        assert_not_frame(header, frame);
    }
    let head = "Exception in thread \"工作线程\" demo.RunException: sample";
    let groups = JournalEntry::parse_folded_output(&(row(head) + &row(frame)), 0, 50).unwrap();
    assert_eq!(groups[0].lines, [head, frame]);
}

#[test]
fn truncated_traceback_context_is_not_a_complete_file_frame() {
    let head = "Traceback (most recent call last):";
    for tail in ["  File \"demo.py\", line 1, in ", "  File \"demo.py\", line 1, in   "] {
        assert_not_frame(head, tail);
    }
    let no_context = row(&format!("{head}\n  File \"demo.py\", line 1"));
    let groups = JournalEntry::parse_folded_output(&no_context, 0, 50).unwrap();
    assert_eq!(groups[0].lines.len(), 2);
}

#[test]
fn malformed_metadata_between_matching_runs_is_never_skipped() {
    for fields in [
        r#""__CURSOR":"\uD83D\uDE""#,
        r#""_BOOT_ID":"\uD83D\uD83D""#,
        r#""\uDC00":"a""#,
        r#""_PID":["2","2"]"#,
        r#""__MONOTONIC_TIMESTAMP":18446744073709551616"#,
        r#""__SEQNUM":-1"#,
    ] {
        invalid_middle(&with_fields(fields));
    }
    let entry = with_fields(r#""__CURSOR":"\ud83d\udee0""#);
    for cut in [r"\ud8", r"\ud83d", r"\ud83d\udee"] {
        let end = entry.find(cut).unwrap() + cut.len();
        invalid_middle(&format!("{}\n", &entry[..end]));
    }
}

#[test]
fn empty_input_zero_budget_and_extreme_exit_codes_have_distinct_results() {
    assert!(JournalEntry::parse_output("", 0, 0).unwrap().is_empty());
    assert!(JournalEntry::parse_folded_output("", 0, 0).unwrap().is_empty());
    assert_error(&row(""), 0, 0, "日志超过请求行数");
    for code in [i32::MIN, i32::MAX] {
        for output in ["", "\u{feff}", "partial diagnostic"] {
            assert_error(output, code, 0, "读取日志失败，请检查权限和 journalctl 版本");
        }
    }
}

#[test]
fn line_limit_counts_discarded_keys_values_and_numeric_padding() {
    for fields in [r#""EXTRA@":"文""#, r#""__CURSOR":"文@""#, r#""_STREAM_ID":"文@""#] {
        let template = with_fields(fields);
        let exact = template.replace('@', &"x".repeat(MAX_LINE + 2 - template.len()));
        assert_eq!(exact.len(), MAX_LINE + 1);
        let raw = JournalEntry::parse_output(&exact, 0, 50).unwrap();
        assert_eq!(json!(raw), json!([{"timestamp":1, "message":"same"}]));
        let groups = JournalEntry::parse_folded_output(&exact, 0, 50).unwrap();
        assert_eq!(groups[0].lines, ["same"]);
        assert_error(&exact.replacen('x', "xx", 1), 0, 50, "单行日志超过 16 KiB 限制");
    }
    let base = with_fields(r#""__MONOTONIC_TIMESTAMP":"@""#);
    let padded = base.replace('@', &"0".repeat(MAX_LINE + 2 - base.len()));
    assert_eq!(padded.len(), MAX_LINE + 1);
    invalid_middle(&padded);
}

#[test]
fn five_hundred_empty_messages_at_one_mib_keep_independent_wire_limits() {
    let empty = row("");
    let mut full = empty.repeat(500);
    let spare = 1024 * 1024 - full.len();
    // JSON whitespace belongs to the wire size, not to the decoded message.
    full = full.replace('\n', &format!("{}\n", " ".repeat(spare / 500)));
    full.insert_str(0, &" ".repeat(spare % 500));
    assert_eq!(full.len(), 1024 * 1024);
    let raw = JournalEntry::parse_output(&full, 0, 500).unwrap();
    assert_eq!(raw.len(), 500);
    let groups = JournalEntry::parse_folded_output(&full, 0, 500).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].occurrences, 500);
    assert_eq!(groups[0].lines, [""]);
    assert_error(&format!(" {full}"), 0, 500, "日志超过 1 MiB 限制");
    assert_error(&empty.repeat(501), 0, u16::MAX, "日志超过请求行数");
}

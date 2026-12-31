//! Local JSONL fixtures only. No journal, SSH channel or system service is needed.
use ops_ssh::JournalEntry;
use serde_json::{json, Value};

const INVALID: &str = "日志格式异常或含控制字符，未更新";

fn row(ms: u64, message: &str) -> String {
    json!({
        "__REALTIME_TIMESTAMP": (ms * 1000).to_string(),
        "MESSAGE": message,
    }).to_string() + "\n"
}

fn with_fields(ms: u64, message: &str, fields: &str) -> String {
    row(ms, message).replacen('{', &format!("{{{fields},"), 1)
}

#[test]
fn invisible_joiner_musical_controls_and_tags_fail_even_in_discarded_fields() {
    for (c, escaped) in [
        ('\u{034f}', r"\u034F"),
        ('\u{1d173}', r"\uD834\uDD73"),
        ('\u{1d17a}', r"\uD834\uDD7A"),
        ('\u{e0001}', r"\uDB40\uDC01"),
        ('\u{e0020}', r"\uDB40\uDC20"),
        ('\u{e007f}', r"\uDB40\uDC7F"),
    ] {
        for entry in [
            row(2, "xMARKy"),
            with_fields(2, "ok", r#""extraMARK":"ok""#),
            with_fields(2, "ok", r#""extra":"MARK""#),
        ] {
            for replacement in [&c.to_string(), escaped] {
                let data = row(1, "ok") + &entry.replace("MARK", replacement);
                assert_eq!(JournalEntry::parse_output(&data, 0, 50).unwrap_err(), INVALID);
                assert_eq!(JournalEntry::parse_folded_output(&data, 0, 50).unwrap_err(), INVALID);
            }
        }
    }
}

#[test]
fn adjacent_unicode_scalars_and_variation_selectors_are_not_filtered_or_normalized() {
    let text = " 例 e\u{301} é \u{034e}\u{0350} \u{1d172}\u{1d17b} 文\u{e0100} 🧩 ";
    let rows = JournalEntry::parse_output(&row(7, text), 0, 50).unwrap();
    assert_eq!(json!(rows), json!([{"timestamp":7,"message":text}]));
}

#[test]
fn priority_checks_decoded_ascii_bytes_even_in_escaped_keys() {
    for (encoded, value) in [(r"\u0030", "0"), (r"\u0037", "7")] {
        let fields = format!(r#""\u0050RIORITY":"{encoded}""#);
        let input = with_fields(1, "WARN", &fields)
            + &with_fields(2, "WARN", &format!(r#""PRIORITY":"{value}""#));
        let raw = JournalEntry::parse_output(&input, 0, 50).unwrap();
        assert_eq!(json!(raw), json!([
            {"timestamp":1,"message":"WARN"}, {"timestamp":2,"message":"WARN"}
        ]));
        assert_eq!(folded(&input), json!([group(1, 2, &["WARN"], 2)]));
    }
    for invalid in [r"\u002f", r"\u0038", r"\u0037\u0030", "٠", "𝟟", "7\u{fe0f}"] {
        let fields = format!(r#""PRIOR\u0049TY":"{invalid}""#);
        let data = row(1, "same") + &with_fields(2, "same", &fields) + &row(3, "same");
        assert_eq!(JournalEntry::parse_output(&data, 0, 50).unwrap_err(), INVALID);
        assert_eq!(JournalEntry::parse_folded_output(&data, 0, 50).unwrap_err(), INVALID);
    }
}

fn folded(output: &str) -> Value {
    json!(JournalEntry::parse_folded_output(output, 0, 50).unwrap())
}

fn group(first: u64, last: u64, lines: &[&str], occurrences: usize) -> Value {
    json!({
        "firstTimestamp": first, "lastTimestamp": last,
        "lines": lines, "occurrences": occurrences,
    })
}

#[test]
fn separate_stack_records_and_encoded_line_breaks_form_the_same_event() {
    let lines = [
        "ERROR demo failed",
        "    at demo.Work.run(Work.java:7)",
        "    at demo.Work.run(Work.java:7)",
        "Caused by: demo.TaskException: 失败",
        "    at demo.Task.call(Task.java:9)",
        "    ... 2 more",
    ];
    let mut data = String::new();
    for (index, message) in lines.iter().enumerate() {
        data.push_str(&row(index as u64 + 1, message));
    }
    assert_eq!(JournalEntry::parse_output(&data, 0, 50).unwrap().len(), 6);
    assert_eq!(folded(&data), json!([group(1, 6, &lines, 1)]));
    for (ms, separator) in [(7, "\n"), (8, "\r\n")] {
        let embedded = row(ms, &lines.join(separator));
        assert_eq!(JournalEntry::parse_output(&embedded, 0, 50).unwrap_err(), INVALID);
        data.push_str(&embedded);
    }
    assert_eq!(folded(&data), json!([group(1, 8, &lines, 3)]));
}

#[test]
fn traceback_ends_before_a_new_event_and_different_stacks_do_not_collapse() {
    let head = "Traceback (most recent call last):";
    let file = r#"  File "demo.py", line 4, in main"#;
    let end = "ValueError: 假数据";
    let other = r#"  File "demo.py", line 5, in main"#;
    let data = row(1, head) + &row(2, file) + &row(3, end) + &row(4, head)
        + &row(5, other) + &row(6, end) + &row(7, "INFO recovered");
    assert_eq!(folded(&data), json!([
        group(1, 3, &[head, file, end], 1),
        group(4, 6, &[head, other, end], 1),
        group(7, 7, &["INFO recovered"], 1)
    ]));
}

#[test]
fn python_source_calls_belong_to_the_preceding_file_once() {
    let lines = [
        "Traceback (most recent call last):",
        r#"  File "demo.py", line 8, in main"#,
        "    demo.run()",
        r#"  File "demo.py", line 5, in run"#,
        "    raise ValueError('样例')",
        "ValueError: 样例",
    ];
    let input = row(1, &lines.join("\n")) + &row(2, "    demo.run()");
    assert_eq!(folded(&input), json!([
        group(1, 1, &lines, 1), group(2, 2, &["    demo.run()"], 1)
    ]));
    let bad = row(1, &lines.join("\n").replace("demo.run()", "demo.run()\n    other()"));
    assert_eq!(JournalEntry::parse_folded_output(&bad, 0, 50).unwrap_err(), INVALID);
}

#[test]
fn at_needs_a_stack_location_and_cannot_hide_an_indented_log_line() {
    let head = "[ERROR] failure";
    for text in [
        "    at 12:30", "    at the office (floor 2)", "    at f()", "    at :9",
        "    at demo.run(a:1", "    at demo.run(a:1) trailing", "    INFO next",
    ] {
        let separate = row(1, head) + &row(2, text);
        assert_eq!(folded(&separate), json!([group(1, 1, &[head], 1), group(2, 2, &[text], 1)]));
        let embedded = row(1, &format!("{head}\n{text}"));
        assert_eq!(JournalEntry::parse_folded_output(&embedded, 0, 50).unwrap_err(), INVALID);
    }
    let frames = [
        head, "    at run (main.js:2:3)", "    at main.js:4:5",
        "    at demo.run(Native Method)", "    at demo.call(Unknown Source)",
    ];
    assert_eq!(folded(&row(1, &frames.join("\n"))), json!([group(1, 1, &frames, 1)]));
}

#[test]
fn orphan_frames_plain_indentation_and_literal_escapes_are_not_stack_boundaries() {
    let messages = [
        "    at demo.run(main.js:2:3)", "ordinary", "    at demo.run(main.js:2:3)",
        "ERRORish", "    at demo.run(main.js:2:3)", "ERROR failed", "    at noon",
        "    arbitrary detail", "Caused by: unrelated", r"ERROR\n    at demo.run(main.js:2:3)",
        "", "    at demo.run(main.js:2:3)",
    ];
    let mut data = String::new();
    for message in messages {
        data.push_str(&row(1, message));
    }
    let expected: Vec<_> = messages.iter().map(|m| group(1, 1, &[m], 1)).collect();
    assert_eq!(folded(&data), json!(expected));
}

#[test]
fn only_adjacent_exact_events_fold_and_times_follow_input_order() {
    let messages = ["é", "é", "é", "e\u{301}", "É", "é ", " é", "é", "", ""];
    let mut data = String::new();
    for (i, message) in messages.iter().enumerate() {
        data.push_str(&row(10 - i as u64, message));
    }
    assert_eq!(folded(&data), json!([
        group(10, 8, &["é"], 3), group(7, 7, &["e\u{301}"], 1),
        group(6, 6, &["É"], 1), group(5, 5, &["é "], 1),
        group(4, 4, &[" é"], 1), group(3, 3, &["é"], 1), group(2, 1, &[""], 2)
    ]));
    assert_eq!(JournalEntry::parse_output(&data, 0, 50).unwrap().len(), messages.len());
}

#[test]
fn known_source_and_priority_boundaries_apply_to_both_frames_and_repeats() {
    let header = "TypeError: bad input";
    let frame = "    at demo.run(main.js:2:3)";
    for key in [
        "PRIORITY", "_MACHINE_ID", "_BOOT_ID", "_PID", "_SYSTEMD_UNIT",
        "_SYSTEMD_INVOCATION_ID", "_STREAM_ID", "SYSLOG_IDENTIFIER", "SYSLOG_PID",
    ] {
        let first = format!(r#""{key}":"0""#);
        let other = format!(r#""{key}":"7""#);
        let data = with_fields(1, header, &first) + &with_fields(2, frame, &other)
            + &with_fields(3, frame, &first) + &row(4, frame)
            + &with_fields(5, header, &other) + &with_fields(6, frame, &other);
        assert_eq!(folded(&data), json!([
            group(1, 1, &[header], 1), group(2, 2, &[frame], 1),
            group(3, 3, &[frame], 1), group(4, 4, &[frame], 1),
            group(5, 6, &[header, frame], 1)
        ]));
    }
}

#[test]
fn different_cursors_do_not_split_a_run_or_leak_metadata() {
    let data = with_fields(1, "x", r#""__CURSOR":"a","__MONOTONIC_TIMESTAMP":"101""#)
        + &with_fields(1, "x", r#""__CURSOR":"b","__MONOTONIC_TIMESTAMP":"102""#)
        + &with_fields(2, "x", r#""__CURSOR":"c","PRIORITY":"0""#);
    assert_eq!(folded(&data), json!([group(1, 1, &["x"], 2), group(2, 2, &["x"], 1)]));
}

#[test]
fn only_stack_breaks_are_allowed_and_no_control_can_hide_in_a_later_frame() {
    let good = row(1, "ERROR failed\n    at demo.run(main.js:2:3)");
    for bad in [
        "INFO first\nERROR forged",
        "ERROR first\n    at demo.run(a:1)\nINFO forged",
        "ERROR first\r    at demo.run(a:1)",
        "ERROR first\n\n    at demo.run(a:1)",
        "ERROR first\n    at demo.run(a:1)\n",
        "ERROR first\n    at demo.\u{e0061}run(a:1)",
        "ERROR first\n    at demo.\u{202e}run(a:1)",
        "ERROR first\n    at demo.run(a:1)\u{2028}",
        "ERROR first\n    at demo.run(a:1)\u{1b}[0m",
        "ERROR first\n    at demo.run(a:\t1)",
    ] {
        let data = good.clone() + &row(2, bad) + &good;
        assert_eq!(JournalEntry::parse_folded_output(&data, 0, 50).unwrap_err(), INVALID);
    }
    let raw_break = good.replace(r"\n", "\n");
    let bad_metadata = with_fields(1, "ok", r#""extra":"ERROR\n    at demo.run(a:1)""#);
    for bad in [raw_break, bad_metadata] {
        assert_eq!(JournalEntry::parse_folded_output(&bad, 0, 50).unwrap_err(), INVALID);
    }
}

#[test]
fn empty_or_cut_after_a_run_never_flushes_a_partial_group() {
    assert_eq!(folded(""), json!([]));
    let prefix = row(1, "same").repeat(3);
    let last = row(2, "ERROR 失败\n    at demo.run(main.js:2:3)");
    for data in ["", &prefix, &last] {
        assert_eq!(JournalEntry::parse_folded_output(data, 124, 50).unwrap_err(),
                   "读取日志超时，请稍后刷新");
    }
    for tail in [
        "\n", "   \n", "    at demo.run(main.js:2:3)\n", last.trim_end(),
        &last[..last.find(r"\n").unwrap() + 1],
        &last.replace(r"\n", "\n"), &last.replace("失败", r"\ud83d"),
        &with_fields(2, "same", r#""PRIORITY":"0","PRIORIT\u0059":"0""#),
    ] {
        let data = prefix.clone() + tail;
        assert_eq!(JournalEntry::parse_folded_output(&data, 0, 50).unwrap_err(), INVALID);
    }
    assert_eq!(folded(&(prefix + &last)), json!([
        group(1, 1, &["same"], 3), group(2, 2, &["ERROR 失败", "    at demo.run(main.js:2:3)"], 1)
    ]));
}

#[test]
fn wire_limits_count_every_record_before_grouping() {
    let frame = "    at demo.run(a:1)";
    let trace = row(1, "ERROR") + &row(2, frame).repeat(49);
    let parsed = JournalEntry::parse_folded_output(&trace, 0, 50).unwrap();
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0].lines.len(), 50);
    for too_many in [trace + &row(3, frame), row(1, "same").repeat(51)] {
        assert_eq!(JournalEntry::parse_folded_output(&too_many, 0, 50).unwrap_err(),
                   "日志超过请求行数");
    }
    let exact = row(1, &"x".repeat(16 * 1024 - row(1, "").len()));
    let full = exact.repeat(64);
    assert_eq!(full.len(), 1024 * 1024);
    assert_eq!(JournalEntry::parse_folded_output(&full, 0, 100).unwrap()[0].occurrences, 64);
    assert_eq!(JournalEntry::parse_folded_output(&(full + &exact), 0, 100).unwrap_err(),
               "日志超过 1 MiB 限制");
    assert_eq!(JournalEntry::parse_folded_output(&exact.replacen('x', "xxx", 1), 0, 50).unwrap_err(),
               "单行日志超过 16 KiB 限制");
}

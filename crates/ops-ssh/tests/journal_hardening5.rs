//! In-memory journalctl output only. Keep wire escapes and duplicate keys intact.
use ops_ssh::JournalEntry;
use serde_json::json;

const INVALID: &str = "日志格式异常或含控制字符，未更新";
const MAX_LINE: usize = 16 * 1024;
const MAX_OUTPUT: usize = 1024 * 1024;
const FRAME: &str = "    at demo.run(例.java:7)";

fn row(message: &str, fields: &str) -> String {
    let extra = if fields.is_empty() { "" } else { "," };
    format!(
        "{{\"__REALTIME_TIMESTAMP\":\"1000\",\"MESSAGE\":{}{extra}{fields}}}\n",
        json!(message)
    )
}

#[track_caller]
fn reject(data: &str, code: i32, limit: u16, expected: &str) {
    // Avoid printing any successful records if a malformed batch slips through.
    assert_eq!(JournalEntry::parse_output(data, code, limit).err().as_deref(), Some(expected));
    assert_eq!(JournalEntry::parse_folded_output(data, code, limit).err().as_deref(), Some(expected));
}

#[track_caller]
fn invalid_middle(bad: &str) {
    let run = row("", r#""_UID":"0","_GID":"0""#).repeat(2);
    reject(&format!("{run}{bad}{run}"), 0, 5, INVALID);
}

#[test]
fn user_and_group_ids_check_decoded_width_range_and_type() {
    for key in [r"_\u0055ID", r"_G\u0049D"] {
        for value in [
            "", "-1", r"\u002d0", "+1", " 1", "1 ", "１", "0.1", "1e2", "00000000000",
            "4294967296", r"429496729\u0036", "18446744073709551616",
        ] {
            invalid_middle(&row("", &format!(r#""{key}":"{value}""#)));
        }
        for value in ["0", "-1", "null", "false", "[]", "{}"] {
            invalid_middle(&row("", &format!(r#""{key}":{value}"#)));
        }
    }
}

#[test]
fn empty_input_and_empty_messages_preserve_distinct_writer_boundaries() {
    assert!(JournalEntry::parse_output("", 0, u16::MAX).unwrap().is_empty());
    assert!(JournalEntry::parse_folded_output("", 0, u16::MAX).unwrap().is_empty());
    for key in ["_UID", "_GID"] {
        let mut data = String::new();
        for id in ["0", "0000000000", "4294967295", r"429496729\u0035"] {
            data.push_str(&row("", &format!(r#""{key}":"{id}""#)));
        }
        data.push_str(&row("", ""));
        data.push_str(&row("", &format!(r#""{key}":"4294967295""#)));
        let raw = JournalEntry::parse_output(&data, 0, 6).unwrap();
        assert_eq!(json!(raw), json!(vec![json!({"timestamp":1,"message":""}); 6]));
        let groups = JournalEntry::parse_folded_output(&data, 0, 6).unwrap();
        assert_eq!(groups.iter().map(|g| g.occurrences).collect::<Vec<_>>(), [1, 1, 2, 1, 1]);
        assert!(groups.iter().all(|g| g.lines == [""]));
    }
}

#[test]
fn frames_do_not_cross_owner_changes_or_expose_metadata() {
    let marker = ["fixture", "private", "metadata"].join("-");
    for change in [r#""_UID":"2","_GID":"1""#, r#""_UID":"1","_GID":"2""#, ""] {
        let owner = format!(r#""_UID":"1","_GID":"1","__CURSOR":"{marker}""#);
        let data = row("ERROR", &owner) + &row(FRAME, change)
            + &row("ERROR", &owner) + &row(FRAME, r#""_UID":"\u0031","_GID":"1""#);
        let groups = JournalEntry::parse_folded_output(&data, 0, 4).unwrap();
        assert_eq!(groups.len(), 3);
        assert_eq!(groups[0].lines, ["ERROR"]);
        assert_eq!(groups[1].lines, [FRAME]);
        assert_eq!(groups[2].lines, ["ERROR", FRAME]);
        assert!(!json!(groups).to_string().contains(&marker));
        assert!(!json!(JournalEntry::parse_output(&data, 0, 4).unwrap()).to_string().contains(&marker));
        let bad = row(&marker, &format!(r#"{owner},"_G\u0049D":"1""#));
        reject(&(data + &bad), 0, 5, INVALID);
    }
}

#[test]
fn application_fields_remain_opaque_and_do_not_split_a_run() {
    let data = row("ok", r#""UID":"-1","GID":"text""#)
        + &row("ok", r#""UID":"4294967296","GID":"""#);
    let groups = JournalEntry::parse_folded_output(&data, 0, 2).unwrap();
    assert_eq!(json!(groups), json!([{
        "firstTimestamp":1, "lastTimestamp":1, "lines":["ok"], "occurrences":2
    }]));
}

#[test]
fn reserved_ignorables_and_shorthand_controls_fail_raw_and_escaped() {
    for c in [
        '\u{2065}', '\u{fff0}', '\u{fff8}', '\u{1bca0}', '\u{1bca1}', '\u{1bca2}', '\u{1bca3}',
        '\u{e0000}', '\u{e0002}', '\u{e001f}', '\u{e0080}', '\u{e00ff}', '\u{e01f0}', '\u{e0fff}',
    ] {
        let escaped: String = c.encode_utf16(&mut [0; 2]).iter()
            .map(|n| format!(r"\u{n:04x}")).collect();
        for mark in [c.to_string(), escaped] {
            for wire in [
                row("a@b", ""), row("", r#""a@b":"ok""#), row("", r#""_BOOT_ID":"a@b""#),
                row("", r#""EXTRA":"a@b""#),
            ] {
                invalid_middle(&wire.replace('@', &mark));
            }
            let trace = row("ERROR\n    at run(a@b:1)", "").replace('@', &mark);
            assert_eq!(JournalEntry::parse_folded_output(&trace, 0, 1).err().as_deref(), Some(INVALID));
        }
    }
}

#[test]
fn neighboring_scalars_literal_escapes_and_selectors_stay_distinct() {
    let text = "例\u{e0100}\u{e01ef} \u{1bc9f}\u{1bca4}\u{e1000} \\u2065";
    let first = row(text, r#""例\udb40\udd00":"ok""#);
    let data = first.clone() + &first.replace('\u{e01ef}', r"\udb40\uddef") + &row("例", "");
    let raw = JournalEntry::parse_output(&data, 0, 3).unwrap();
    assert_eq!(json!(raw)[1]["message"], text);
    let groups = JournalEntry::parse_folded_output(&data, 0, 3).unwrap();
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0].lines, [text]);
    assert_eq!(groups[0].occurrences, 2);
}

#[test]
fn interrupted_surrogate_pair_after_escaped_quotes_never_finishes_a_run() {
    let end = row("", r#""_UID":"1","EXTRA":"fixture\\\"\udb40\udd00""#);
    let prefix = end.repeat(2);
    for cut in end.find(r"\\").unwrap()..end.len() {
        let data = format!("{prefix}{}", &end[..cut]);
        reject(&data, 0, 3, INVALID);
        if cut < end.len() - 1 {
            reject(&(data + "\n"), 0, 3, INVALID);
        }
    }
    let groups = JournalEntry::parse_folded_output(&(prefix + &end), 0, 3).unwrap();
    assert_eq!(groups[0].occurrences, 3);
}

fn padded(message: &str, fields: &str, bytes_with_lf: usize) -> String {
    let mut data = row(message, &format!(r#""EXTRA":"@",{fields}"#));
    let padding = "0".repeat(bytes_with_lf - data.len());
    data.insert_str(data.find('@').unwrap(), &padding);
    data
}

#[test]
fn owner_validation_at_the_last_byte_of_a_maximum_line() {
    let data = padded("", r#""_UID":"429496729\u0035""#, MAX_LINE + 1);
    assert_eq!(data.len(), MAX_LINE + 1);
    assert_eq!(JournalEntry::parse_output(&data, 0, 1).unwrap().len(), 1);
    assert_eq!(JournalEntry::parse_folded_output(&data, 0, 1).unwrap().len(), 1);
    invalid_middle(&data.replace(r"\u0035", r"\u0036"));
    invalid_middle(&padded("", r#""_UID":"0","_\u0055ID":"0""#, MAX_LINE + 1));
    reject(&format!(" {data}"), 0, 1, "单行日志超过 16 KiB 限制");
    let template = row("", r#""_GID":"@""#);
    let zeros = "0".repeat(MAX_LINE + 2 - template.len());
    invalid_middle(&template.replace('@', &zeros));
}

#[test]
fn repeated_stacks_count_every_record_and_byte_before_folding() {
    // 500 records, 250 identical stacks. Budget includes JSON metadata and LF.
    let owner = r#""_UID":"0","_GID":"4294967295""#;
    let size = MAX_OUTPUT / 500 - 1;
    let pair = padded("ERROR", owner, size) + &padded(FRAME, owner, size);
    let mut data = pair.repeat(249);
    data.push_str(&padded("ERROR", owner, size));
    data.push_str(&padded(FRAME, owner, MAX_OUTPUT - data.len()));
    assert_eq!(data.len(), MAX_OUTPUT);
    assert_eq!(JournalEntry::parse_output(&data, 0, 500).unwrap().len(), 500);
    let groups = JournalEntry::parse_folded_output(&data, 0, 500).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].lines, ["ERROR", FRAME]);
    assert_eq!(groups[0].occurrences, 250);
    reject(&data, 0, 499, "日志超过请求行数");
    reject(&(pair.repeat(250) + &row("", owner)), 0, u16::MAX, "日志超过请求行数");
    data.insert(0, ' ');
    reject(&data, 0, 500, "日志超过 1 MiB 限制");
    reject(&data, -1, 0, "读取日志失败，请检查权限和 journalctl 版本");
}

#[track_caller]
fn independent(head: &str, tail: &str) {
    let data = row(head, "") + &row(tail, "");
    let groups = JournalEntry::parse_folded_output(&data, 0, 2).unwrap();
    assert_eq!(groups.len(), 2, "{tail:?}");
    assert_eq!(groups[1].lines, [tail]);
    let embedded = row(&format!("{head}\r\n{tail}"), "");
    assert_eq!(JournalEntry::parse_folded_output(&embedded, 0, 1).err().as_deref(), Some(INVALID));
}

#[test]
fn unmatched_frame_delimiters_do_not_capture_an_independent_record() {
    for tail in [
        "    at run((例.java:1)", "    at run(例.java):1)", "    at run)(Native Method)",
        "    at demo.js):2:3",
    ] {
        independent("ERROR", tail);
    }
}

const TRACE: &str = "Traceback (most recent call last):\n  File \"例.py\", line 2";

#[test]
fn truncated_or_chained_python_expressions_are_not_a_simple_call() {
    for tail in [
        "    run(other()", "    run())", "    run() or other()", "    raise Error('cut)",
        r#"    run("unfinished\")"#,
    ] {
        independent(TRACE, tail);
    }
}

#[test]
fn balanced_path_parentheses_nested_calls_and_quoted_delimiters_survive() {
    for event in [
        r"ERROR
    at run (C:\O'Brien (demo)\例.js:1:2)".to_owned(),
        format!(r#"{TRACE}
    raise ValueError(helper(")", 'it\'s (ok'))"#),
    ] {
        let data = row(&event, "").repeat(2);
        let groups = JournalEntry::parse_folded_output(&data, 0, 2).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].lines.join("\n"), event);
        assert_eq!(groups[0].occurrences, 2);
    }
}

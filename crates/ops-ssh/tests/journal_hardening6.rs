//! Local JSONL fixtures. Build the field list by hand to preserve wire escapes and duplicate keys.
use ops_ssh::JournalEntry;
use serde_json::json;

const INVALID: &str = "日志格式异常或含控制字符，未更新";
const MAX_LINE: usize = 16 * 1024;
const MAX_OUTPUT: usize = 1024 * 1024;
const FRAME: &str = "    at demo.run(例.java:7)";
const TRACE: &str = "Traceback (most recent call last):\n  File \"例.py\", line 2";
const IDS: [(&str, &str); 3] = [
    ("_SYSTEMD_OWNER_UID", r"_SYSTEMD_OWNER_\u0055ID"),
    ("_AUDIT_LOGINUID", r"_AUDIT_\u004cOGINUID"),
    ("_AUDIT_SESSION", r"_AUDIT_SESSIO\u004e"),
];

fn row(message: &str, fields: &str) -> String {
    let comma = if fields.is_empty() { "" } else { "," };
    format!(
        "{{\"__REALTIME_TIMESTAMP\":\"1000\",\"MESSAGE\":{}{comma}{fields}}}\n",
        json!(message)
    )
}

#[track_caller]
fn reject(data: &str, code: i32, limit: u16, expected: &str) {
    // Neither an unexpected success nor the input should be printed on failure.
    assert_eq!(JournalEntry::parse_output(data, code, limit).err().as_deref(), Some(expected));
    assert_eq!(JournalEntry::parse_folded_output(data, code, limit).err().as_deref(), Some(expected));
}

#[test]
fn owner_and_audit_numbers_reject_bad_values_in_the_middle_of_a_run() {
    let good = row("same", "").repeat(2);
    for (_, escaped) in IDS {
        for value in [
            r#""429496729\u0036""#, r#""18446744073709551616""#, r#""00000000000""#,
            r#""-1""#, r#""\u002d0""#, r#""+1""#, r#""１""#, r#""""#, r#"" 1""#,
            r#""1e2""#, r#""0.0""#, "0", "-1", "1e-9999", "null", "false", "[]", "{}",
        ] {
            let bad = row("same", &format!(r#""{escaped}":{value}"#));
            reject(&format!("{good}{bad}{good}"), 0, 5, INVALID);
        }
    }
}

#[test]
fn empty_messages_keep_decoded_id_boundaries_and_hide_metadata() {
    assert!(JournalEntry::parse_output("", 0, 0).unwrap().is_empty());
    assert!(JournalEntry::parse_folded_output("", 0, 0).unwrap().is_empty());
    for (key, escaped) in IDS {
        let first = row("", &format!(r#""{key}":"4294967295""#));
        let data = first.clone()
            + &row("", &format!(r#""{escaped}":"429496729\u0035""#))
            + &row("", &format!(r#""{key}":"0000000000""#))
            + &row("", &format!(r#""{key}":"0""#))
            + &row("", "")
            + &first;
        let raw = JournalEntry::parse_output(&data, 0, 6).unwrap();
        assert_eq!(json!(raw), json!(vec![json!({"timestamp":1, "message":""}); 6]));
        let groups = JournalEntry::parse_folded_output(&data, 0, 6).unwrap();
        assert_eq!(groups.iter().map(|g| g.occurrences).collect::<Vec<_>>(), [2, 1, 1, 1, 1]);
        assert!(groups.iter().all(|g| g.lines == [""]));
        assert!(!json!(groups).to_string().contains(key));
    }
}

#[test]
fn user_service_and_audit_changes_break_continuations_even_with_the_same_pid() {
    let common = r#""_PID":"8","_UID":"0","_SYSTEMD_UNIT":"user@0.service""#;
    for key in ["_SYSTEMD_USER_UNIT", "_SYSTEMD_OWNER_UID", "_AUDIT_LOGINUID", "_AUDIT_SESSION"] {
        let field = |value: &str| format!(r#"{common},"{key}":"{value}""#);
        let first = field("1");
        for other in [field("2"), common.to_owned()] {
            let data = row("ERROR", &first) + &row(FRAME, &other) + &row(FRAME, &first)
                + &row("ERROR", &first) + &row(FRAME, &field(r"\u0031"));
            let groups = JournalEntry::parse_folded_output(&data, 0, 5).unwrap();
            assert_eq!(groups.len(), 4, "{key}");
            assert_eq!(groups[0].lines, ["ERROR"]);
            assert_eq!(groups[1].lines, [FRAME]);
            assert_eq!(groups[2].lines, [FRAME]);
            assert_eq!(groups[3].lines, ["ERROR", FRAME]);
        }
    }
}

#[test]
fn user_unit_is_compared_verbatim_and_application_fields_stay_opaque() {
    let unit = r#""_SYSTEMD_USER_UNIT":"例\udb40\udd00.service""#;
    let data = row("ok", &format!(r#"{unit},"AUDIT_SESSION":"-1","AUDIT_LOGINUID":"text""#))
        + &row("ok", "\"_SYSTEMD_USER_UNIT\":\"例\u{e0100}.service\",\"SYSTEMD_OWNER_UID\":\"-1\"")
        + &row("ok", r#""_SYSTEMD_USER_UNIT":"例\udb40\uddef.service""#)
        + &row("ok", r#""_SYSTEMD_USER_UNIT":"例\\udb40\\uddef.service""#);
    let groups = JournalEntry::parse_folded_output(&data, 0, 4).unwrap();
    assert_eq!(groups.iter().map(|g| g.occurrences).collect::<Vec<_>>(), [2, 1, 1]);
    for result in [json!(groups), json!(JournalEntry::parse_output(&data, 0, 4).unwrap())] {
        assert!(!result.to_string().contains(".service"));
    }
}

#[test]
fn reserved_scalars_inside_source_values_and_escaped_keys_are_all_rejected() {
    let mut count = 0;
    for n in [0x2065, 0xe0000].into_iter()
        .chain(0xfff0..=0xfff8)
        .chain(0xe0002..=0xe001f)
        .chain(0xe0080..=0xe00ff)
        .chain(0xe01f0..=0xe0fff)
    {
        let c = char::from_u32(n).unwrap();
        let escaped: String = c.encode_utf16(&mut [0; 2]).iter().map(|n| format!(r"\u{n:04x}")).collect();
        reject(&row("", &format!(r#""_SYSTEMD_USER_UNIT":"a{c}b""#)), 0, 1, INVALID);
        reject(&row("", &format!(r#""_AUDIT_{escaped}SESSION":"1""#)), 0, 1, INVALID);
        count += 1;
    }
    assert_eq!(count, 3769);
}

#[test]
fn direct_deserialization_and_batch_errors_do_not_echo_unexpected_scalars() {
    let marker = ["private", "fixture", "diagnostic"].join("-");
    let scalar = json!(marker).to_string();
    let err = serde_json::from_str::<JournalEntry>(&scalar).err().unwrap();
    assert!(!err.to_string().contains(&marker));
    let data = row(&marker, "") + &scalar + "\n";
    reject(&data, 0, 2, INVALID);
    reject(&data, 255, 2, "连接已断开，请重新连接");
}

#[test]
fn a_cut_or_duplicated_escaped_source_cannot_complete_a_run() {
    for (key, escaped) in IDS {
        let last = row("", &format!(r#""{escaped}":"429496729\u0035""#));
        let prefix = last.repeat(2);
        for cut in last.find('\\').unwrap()..last.len() {
            let partial = format!("{prefix}{}", &last[..cut]);
            reject(&partial, 0, 3, INVALID);
            if cut < last.len() - 1 {
                reject(&(partial + "\n"), 0, 3, INVALID);
            }
        }
        let duplicate = row("", &format!(r#""{key}":"0","{escaped}":"\u0030""#));
        reject(&(prefix + &duplicate), 0, 3, INVALID);
    }
}

#[test]
fn a_full_line_still_checks_the_final_id_and_counts_wire_bytes() {
    for (key, _) in IDS {
        let mut data = row("例", &format!(r#""{key}":"429496729\u0035""#));
        data.insert_str(data.find('例').unwrap(), &"x".repeat(MAX_LINE + 1 - data.len()));
        assert_eq!(data.len(), MAX_LINE + 1);
        assert_eq!(JournalEntry::parse_output(&data, 0, 1).unwrap().len(), 1);
        assert_eq!(JournalEntry::parse_folded_output(&data, 0, 1).unwrap().len(), 1);
        reject(&data.replace(r"\u0035", r"\u0036"), 0, 1, INVALID);
        reject(&format!(" {data}"), 0, 1, "单行日志超过 16 KiB 限制");
        let mut zeros = row("", &format!(r#""{key}":"""#));
        zeros.insert_str(zeros.len() - 3, &"0".repeat(MAX_LINE + 1 - zeros.len()));
        reject(&zeros, 0, 1, INVALID);
    }
}

#[test]
fn only_the_last_user_unit_differs_at_the_batch_and_record_limits() {
    let mut line = row("", r#""_SYSTEMD_USER_UNIT":"例.service""#);
    line.insert_str(line.find('例').unwrap(), &"x".repeat(MAX_OUTPUT / 500 - line.len()));
    let mut data = line.repeat(499) + &line.replace('例', "另");
    data.insert_str(0, &" ".repeat(MAX_OUTPUT - data.len()));
    assert_eq!(data.len(), MAX_OUTPUT);
    assert_eq!(JournalEntry::parse_output(&data, 0, 500).unwrap().len(), 500);
    let groups = JournalEntry::parse_folded_output(&data, 0, 500).unwrap();
    assert_eq!(groups.iter().map(|g| g.occurrences).collect::<Vec<_>>(), [499, 1]);
    reject(&data, 0, 499, "日志超过请求行数");
    reject(&(line.repeat(500) + &row("", "")), 0, u16::MAX, "日志超过请求行数");
    data.insert(0, ' ');
    reject(&data, 0, 500, "日志超过 1 MiB 限制");
}

#[track_caller]
fn independent(head: &str, tail: &str) {
    let separate = row(head, "") + &row(tail, "");
    let groups = JournalEntry::parse_folded_output(&separate, 0, 2).unwrap();
    assert_eq!(groups.len(), 2, "{tail:?}");
    assert_eq!(groups[1].lines, [tail]);
    let joined = row(&format!("{head}\r\n{tail}"), "");
    reject(&joined, 0, 1, INVALID);
}

#[test]
fn mismatched_collection_delimiters_are_not_python_continuations() {
    for tail in [
        "    run([1)", "    run(x])", "    run({1: 2)", "    run(x})",
        "    run([{]})", "    raise Error(helper([x)])", r#"    run({"key": "]")"#,
    ] {
        independent(TRACE, tail);
    }
}

#[test]
fn an_elision_ends_the_current_frame_list_but_can_precede_a_cause() {
    let head = format!("ERROR\n{FRAME}\n    ... 1 more");
    independent(&head, FRAME);
    independent(&head, "    ... 2 more");
    let event = format!("{head}\nCaused by: DemoError: 例\n{FRAME}\n    ... 2 more");
    let groups = JournalEntry::parse_folded_output(&row(&event, "").repeat(2), 0, 2).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].lines.join("\n"), event);
    assert_eq!(groups[0].occurrences, 2);
}

#[test]
fn nested_collections_quoted_brackets_and_path_literals_remain_valid() {
    let call = r#"    raise Error(helper([{"值": 'it\'s ]'}, ("]}", 1)]))"#;
    for event in [
        format!("{TRACE}\n{call}"),
        "ERROR\n    at run(目录[副本/例}.java:9)".to_owned(),
    ] {
        let groups = JournalEntry::parse_folded_output(&row(&event, ""), 0, 1).unwrap();
        assert_eq!(groups[0].lines.join("\n"), event);
    }
}

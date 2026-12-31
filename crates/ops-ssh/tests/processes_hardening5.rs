//! Synthetic nine-column snapshots only. No SSH connection or local ps.
use ops_ssh::Process;
use serde_json::json;

const HEADER: &str = "PID PPID USER CPU MEM RSS STAT ETIME COMM\n";
const FIRST: &str = "1 0 demo 0 0 0 S 00:01 first\n";
const LAST: &str = "3 1 demo 0 0 0 S 00:03 last\n";
const BAD_ROW: &str = "进程字段缺失、异常或过长，未更新进程列表";

fn middle_row(row: &str) -> String {
    format!("{HEADER}{FIRST}{row}\n{LAST}")
}

#[test]
fn khmer_and_hieroglyph_controls_in_either_name_reject_the_snapshot() {
    for c in ('\u{17b4}'..='\u{17b5}').chain('\u{13430}'..='\u{1343f}') {
        for row in [
            format!("2 1 虚{c}构 0 0 0 R 00:02 job"),
            format!("2 1 demo 0 0 0 R 00:02 任{c}务"),
            format!("2 1 {c} 0 0 0 R 00:02 job"),
            format!("2 1 demo 0 0 0 R 00:02 {c}"),
        ] {
            let error = Process::parse_output(&middle_row(&row), 0).unwrap_err();
            assert_eq!(error, BAD_ROW, "U+{:04X}", c as u32);
        }
    }
}

#[test]
fn adjacent_scalars_and_literal_escapes_survive_at_both_field_limits() {
    let adjacent = "\u{17b3}\u{17b6}\u{1342f}\u{13440}";
    let literal = r"\u17b4\u{13430}";
    let label = format!("{adjacent}{literal}");
    let user = format!("{}{label}", "u".repeat(64 - label.len()));
    let name = format!("{}{label}", "n".repeat(255 - label.len()));
    assert_eq!((user.len(), name.len()), (64, 255));

    // Move one byte from padding into a field without changing the row length.
    let snapshot = |user: &str, name: &str| {
        let row = format!("2 1 {user} 0 0 0 R 00:02 {name}");
        middle_row(&(" ".repeat(1024 - row.len()) + &row))
    };
    let rows = json!(Process::parse_output(&snapshot(&user, &name), 0).unwrap());
    assert_eq!(rows[1]["user"], user);
    assert_eq!(rows[1]["name"], name);
    for output in [snapshot(&format!("x{user}"), &name), snapshot(&user, &format!("x{name}"))] {
        assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW);
    }
}

#[test]
fn a_restored_lf_cannot_replace_the_only_visible_character_in_comm() {
    let prefix = format!("2 1 demo 0 0 0 R 00:02 {}\u{a0}", "\u{e0100}".repeat(63));
    let complete = middle_row(&format!("{prefix}x"));
    let rows = json!(Process::parse_output(&complete, 0).unwrap());
    assert_eq!(rows[1]["name"].as_str().unwrap().len(), 255);
    assert_eq!(Process::parse_output(&middle_row(&prefix), 0).unwrap_err(), BAD_ROW);
}

#[test]
fn a_header_only_snapshot_needs_every_column_byte_even_with_trailing_padding() {
    let columns = HEADER.strip_suffix('\n').unwrap();
    let padded = format!("{columns:<1024}\n");
    assert!(Process::parse_output(&padded, 0).unwrap().is_empty());
    let invalid = Process::parse_output("PID\n", 0).unwrap_err();
    for output in [format!("{columns:<1025}\n"), format!("{columns:<1024}"), format!("{padded} ")] {
        assert_eq!(Process::parse_output(&output, 0).unwrap_err(), invalid);
    }
    for index in 0..columns.len() {
        let mut damaged = columns.to_owned();
        damaged.remove(index);
        let output = format!("{damaged:<1024}\n");
        assert_eq!(Process::parse_output(&output, 0).unwrap_err(), invalid, "byte {index}");
    }
}

#[test]
fn controls_in_header_padding_never_yield_an_empty_list() {
    let columns = HEADER.trim_end();
    for c in ('\0'..='\x1f').chain('\x7f'..='\u{9f}') {
        let output = format!("{columns}  {c}  \n");
        assert!(Process::parse_output(&output, 0).is_err(), "U+{:04X}", c as u32);
    }
}

#[test]
fn negative_and_out_of_range_values_fail_without_changing_column_widths() {
    let fields = [
        "2147483646", "2147483647", "demo", "99999999.9", "00000100.0",
        "9007199254740991", "R+lsLN<", "99999999-23:59:59", "job",
    ];
    let output = middle_row(&fields.join(" "));
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[1]["ppid"], i32::MAX);
    assert_eq!(rows[1]["rssKib"], (1_u64 << 53) - 1);
    assert_eq!(rows[1]["cpu"], 99_999_999.9);
    assert_eq!(rows[1]["memory"], 100.0);
    for (index, bad) in [
        (0, "-147483646"), (0, "2147483648"), (0, "9999999999"),
        (1, "-147483647"), (1, "2147483648"), (1, "9999999999"),
        (3, "-9999999.9"), (3, "0100000000"),
        (4, "-0000100.0"), (4, "00000100.1"),
        (5, "-007199254740991"), (5, "9007199254740992"),
        (7, "-9999999-23:59:59"), (7, "99999999-24:00:00"),
    ] {
        let mut changed = fields;
        assert_eq!(changed[index].len(), bad.len());
        changed[index] = bad;
        let output = middle_row(&changed.join(" "));
        assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW, "column {index}");
    }
}

#[test]
fn six_stat_flags_must_be_distinct_even_when_the_length_is_unchanged() {
    let flags = "+lsLN<";
    for state in "RSDTtZXxKWPI".chars() {
        let row = |flags: &str| middle_row(&format!("2 1 demo 0 0 0 {state}{flags} 00:02 job"));
        let rows = json!(Process::parse_output(&row(flags), 0).unwrap());
        assert_eq!(rows[1]["stat"], format!("{state}{flags}"));
        for (index, flag) in flags.char_indices() {
            let mut duplicate = flags.to_owned();
            let replace = (index + 3) % flags.len();
            duplicate.replace_range(replace..replace + 1, &flag.to_string());
            assert_eq!(Process::parse_output(&row(&duplicate), 0).unwrap_err(), BAD_ROW);
        }
    }
}

#[test]
fn a_duplicate_still_counts_as_an_extra_row_past_the_limit() {
    let mut output = HEADER.to_owned();
    for pid in 1..=2047 {
        output.push_str(&format!("{pid} 0 demo 0 0 0 S 00:01 job\n"));
    }
    let duplicate = "0000000001 2047 组 0 0 0 Z 00:00 任务\n";
    let repeated = format!("{output}{duplicate}");
    assert!(Process::parse_output(&repeated, 0).unwrap_err().contains("重复 PID"));
    output.push_str("2048 0 demo 0 0 0 S 00:01 job\n");
    assert_eq!(Process::parse_output(&output, 0).unwrap().len(), 2048);
    output.push_str(duplicate);
    assert_eq!(Process::parse_output(&output, 0).unwrap_err(), "进程列表超过 2048 行数据限制");
}

#[test]
fn a_command_ending_in_ps_does_not_hide_the_actual_diagnostic() {
    let generic = Process::parse_output("", 1).unwrap_err();
    let denied = Process::parse_output("", 126).unwrap_err();
    let missing = Process::parse_output("", 127).unwrap_err();
    let cut = "2 1 timeout 0 0 0 R 00:02 ps: not found";
    for other in [
        "apps: not found", "sh: OPS: command not found", "check-ps: not found", "组ps: not found",
    ] {
        let output = format!("{HEADER}{FIRST}{other}\n{cut}");
        assert_eq!(Process::parse_output(&output, 1).unwrap_err(), generic);
        let output = format!("{other}\n1 Operation not permitted\n{cut}");
        assert_eq!(Process::parse_output(&output, 1).unwrap_err(), denied);
    }
    for diagnostic in [
        "PS: NOT FOUND", "sh:1:ps: not found", "sh:\tps: command not found",
        "env: /usr/bin/ps: not found", "apps: not found ps: not found",
    ] {
        assert_eq!(Process::parse_output(diagnostic, 1).unwrap_err(), missing);
    }
}

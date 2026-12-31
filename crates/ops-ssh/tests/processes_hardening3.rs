//! Synthetic procps-ng output only. No SSH channel or local process query.
use ops_ssh::Process;
use serde_json::json;

const HEADER: &str = "PID PPID USER CPU MEM RSS STAT ETIME COMM\n";
const FIRST: &str = "1 0 demo 0 0 0 S 00:01 worker\n";
const FIELDS: [&str; 9] = ["23", "1", "demo", "1.2", "0", "42", "R", "03:45", "worker"];
const BAD_ROW: &str = "进程字段缺失、异常或过长，未更新进程列表";

fn reject_field(index: usize, value: &str) {
    let mut fields = FIELDS;
    fields[index] = value;
    let output = format!("{HEADER}{FIRST}{}\n", fields.join(" "));
    assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW);
}

#[test]
fn invisible_format_controls_cannot_hide_inside_user_or_comm() {
    let controls = ['\u{ad}', '\u{34f}', '\u{180e}', '\u{e0001}']
        .into_iter()
        .chain('\u{2061}'..='\u{2064}')
        .chain('\u{206a}'..='\u{206f}')
        .chain('\u{fff9}'..='\u{fffb}')
        .chain('\u{1d173}'..='\u{1d17a}')
        .chain('\u{e0020}'..='\u{e007f}');
    for c in controls {
        for index in [2, 8] {
            reject_field(index, &format!("任{c}务"));
        }
    }
}

#[test]
fn joiners_and_variation_selectors_cannot_supply_a_user() {
    for user in ["\u{200c}", "\u{200d}\u{200c}", "\u{fe0f}", "\u{e0100}\u{200d}"] {
        reject_field(2, user);
    }
}

#[test]
fn selectors_mixed_with_whitespace_do_not_supply_a_comm() {
    for c in ['\u{180b}', '\u{180d}', '\u{180f}', '\u{fe00}', '\u{fe0f}', '\u{e0100}', '\u{e01ef}'] {
        reject_field(8, &format!("\u{3000}{c} \u{200d}"));
    }
}

#[test]
fn real_text_keeps_joiners_selectors_and_adjacent_unicode_scalars() {
    let user = "می\u{200c}روم";
    let name = "🧑\u{200d}💻 ✈\u{fe0f} 字\u{e0100} e\u{301} \u{1d172}\u{1d17b}";
    let output = format!("{HEADER}23 1 {user} 0 0 0 R 00:01 {name}\n");
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["user"], user);
    assert_eq!(rows[0]["name"], name);
}

#[test]
fn user_limit_counts_four_byte_selectors_without_stripping_them() {
    let user = format!("{}\u{e0100}", "字".repeat(20));
    assert_eq!(user.len(), 64);
    let output = format!("{HEADER}23 1 {user} 0 0 0 R 00:01 worker\n");
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["user"], user);
    reject_field(2, &format!("x{user}"));
}

#[test]
fn blank_or_restarted_snapshots_never_clear_or_append_to_the_list() {
    let padded = format!("   {}   \n", HEADER.trim_end());
    assert!(Process::parse_output(&padded, 0).unwrap().is_empty());
    for blank in ["\n \n", "\u{3000}\u{a0}\n", "\0\n", "\u{fe0f}\n"] {
        for output in [
            blank.to_owned(),
            format!("{blank}{padded}"),
            format!("{padded}{blank}"),
            format!("{padded}{FIRST}{blank}{}\n", FIELDS.join(" ")),
        ] {
            assert!(Process::parse_output(&output, 0).is_err());
        }
    }
    for tail in [HEADER, "PID PPID USER\n", "ps: interrupted\n", "23 1 demo 0 0 0 R 00:01  \n"] {
        let output = format!("{padded}{FIRST}{tail}");
        assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW);
    }
}

#[test]
fn exit_status_takes_priority_over_diagnostic_words_in_truncated_data() {
    let partial = format!("{HEADER}{FIRST}23 1 timeout 0 0 0 R 00:01 ps: not found");
    for (code, expected) in [(124, "超时"), (126, "权限"), (255, "断开")] {
        let error = Process::parse_output("", code).unwrap_err();
        assert!(error.contains(expected));
        assert_eq!(Process::parse_output(&partial, code).unwrap_err(), error);
    }
}

#[test]
fn diagnostic_fallback_ignores_user_and_comm_but_reads_merged_errors() {
    let data = format!("{HEADER}   23  1 timeout 0 0 0 R 00:01 ps: not found\n");
    assert_eq!(Process::parse_output(&data, 0).unwrap().len(), 1);
    let generic = Process::parse_output("", 1).unwrap_err();
    assert_eq!(Process::parse_output(&data, 1).unwrap_err(), generic);
    for (diagnostic, code) in [
        ("1 Permission denied", 126),
        ("BROKEN PIPE", 255),
        ("Timed out", 124),
        ("ps: command not found", 127),
    ] {
        let expected = Process::parse_output("", code).unwrap_err();
        let output = format!("{data}{diagnostic} fixture-only\n");
        assert_eq!(Process::parse_output(&output, 1).unwrap_err(), expected);
    }
}

#[test]
fn identical_rows_at_the_process_limit_are_distinct_only_by_pid() {
    let mut output = HEADER.to_owned();
    for pid in 1..=2047 {
        output.push_str(&format!("{pid} 0 demo 0 0 0 S 00:01 worker\n"));
    }
    for pid in ["2047", "0000000001"] {
        let duplicate = format!("{output}{pid} 0 demo 0 0 0 S 00:01 worker\n");
        assert_eq!(
            Process::parse_output(&duplicate, 0).unwrap_err(),
            "进程列表出现重复 PID，未更新列表"
        );
    }
    output.push_str("2147483647 0 demo 0 0 0 S 00:01 worker\n");
    assert_eq!(Process::parse_output(&output, 0).unwrap().len(), 2048);
}

#[test]
fn negative_zero_unicode_minus_and_integer_overflow_reject_the_last_row() {
    let long = "9".repeat(800);
    for index in [0, 1, 3, 4, 5] {
        for field in ["-000", "−1", "18446744073709551616", &long] {
            reject_field(index, field);
        }
    }
    for field in ["-1-00:00:00", "1--1:00:00", "00:-1:00", "00:-0", "99999999-23:59:60"] {
        reject_field(7, field);
    }
}

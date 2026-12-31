//! In-memory procps-ng fixtures only. No shell, host or SSH channel.
use ops_ssh::Process;
use serde_json::json;
use std::fmt::Write;

const HEADER: &str = "PID PPID USER CPU MEM RSS STAT ETIME COMM\n";
const BAD_ROW: &str = "进程字段缺失、异常或过长，未更新进程列表";

fn names(user: &str, comm: &str) -> String {
    format!("{HEADER}1 0 demo 0 0 0 S 00:01 first\n\
             2 1 {user} 0 0 0 S 00:02 {comm}\n3 1 demo 0 0 0 S 00:03 last\n")
}

#[test]
fn reserved_default_ignorables_cannot_supply_or_hide_in_either_name() {
    let reserved = ['\u{2065}', '\u{e0000}'].into_iter()
        .chain('\u{fff0}'..='\u{fff8}')
        .chain('\u{e0002}'..='\u{e001f}')
        .chain('\u{e0080}'..='\u{e00ff}')
        .chain('\u{e01f0}'..='\u{e0fff}');
    for c in reserved {
        for field in [c.to_string(), format!("任{c}务")] {
            for output in [names(&field, "job"), names("demo", &field)] {
                assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW, "U+{:X}", c as u32);
            }
        }
    }
}

#[test]
fn shorthand_controls_at_the_name_limits_invalidate_the_snapshot() {
    let user = "组".repeat(20);
    let comm = "x".repeat(251);
    for c in '\u{1bca0}'..='\u{1bca3}' {
        for output in [
            names(&format!("{user}{c}"), "job"),
            names("demo", &format!("{comm}{c}")),
            names(&format!("a{c}b"), "job"),
            names("demo", &format!("a{c}b")),
        ] {
            assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW);
        }
    }
}

#[test]
fn the_entire_supplementary_selector_range_stays_literal_with_text() {
    let edge = "\u{1bc9f}\u{1bca4}\u{e1000}\\u2065";
    let user = format!("{edge}{}", "u".repeat(60 - edge.len()));
    let comm = format!("{edge}{}", "n".repeat(251 - edge.len()));
    for c in '\u{e0100}'..='\u{e01ef}' {
        let user = format!("{user}{c}");
        let comm = format!("{comm}{c}");
        assert_eq!((user.len(), comm.len()), (64, 255));
        let rows = json!(Process::parse_output(&names(&user, &comm), 0).unwrap());
        assert_eq!(rows[1]["user"], user);
        assert_eq!(rows[1]["name"], comm);
        for output in [names(&format!("{user}x"), &comm), names(&user, &format!("{comm}x"))] {
            assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW);
        }
    }
}

#[test]
fn a_duplicate_header_label_cannot_report_an_empty_snapshot() {
    let labels: Vec<_> = HEADER.trim_end().split(' ').collect();
    for (i, label) in labels.iter().enumerate() {
        for other in &labels {
            if label == other { continue; }
            let mut changed = labels.clone();
            changed[i] = other;
            let output = format!("{:<1024}\n", changed.join(" "));
            assert!(Process::parse_output(&output, 0).unwrap_err().contains("格式异常"));
        }
    }
}

#[test]
fn invalid_numbers_in_a_repeated_row_are_checked_before_pid_deduplication() {
    let fields = ["0000000001", "0", "demo", "99999999.9", "100.0", "9007199254740991",
                  "R", "99999999-23:59:59", "task"];
    let prefix = format!("{HEADER}1 0 demo 0 0 0 R 00:00 task\n");
    let error = |fields: &[&str]| {
        Process::parse_output(&format!("{prefix}{}\n", fields.join(" ")), 0).unwrap_err()
    };
    assert!(error(&fields).contains("重复 PID"));
    // Neither wrapping to 1 (PID) or 0 (parent/RSS), nor clipping a value
    // to its limit may turn an invalid row into an ordinary duplicate.
    for (index, over, negative) in [
        (0, "4294967297", "-4294967295"),
        (1, "4294967296", "-2147483648"),
        (3, "100000000.0", "-0000000.1"),
        (4, "100.1", "-00000.1"),
        (5, "9007199254740992", "-9007199254740991"),
        (5, "18446744073709551616", "-9223372036854775808"),
        (7, "100000000-00:00:00", "-0000001-00:00:00"),
    ] {
        for bad in [over, negative] {
            let mut changed = fields;
            changed[index] = bad;
            assert_eq!(error(&changed), BAD_ROW, "column {index}");
        }
    }
}

#[test]
fn truncated_duplicate_at_the_wire_limit_obeys_framing_then_row_limits() {
    const LIMIT: usize = 512 * 1024;
    let mut prefix = HEADER.to_owned();
    for pid in 1..=2047 {
        let row = format!("{pid} 0 demo 0 0 0 R 00:01 task");
        writeln!(prefix, "{row:>255}").unwrap();
    }
    let partial = "0000000001 0 demo 0 0 0 S 00:01 ";
    for (extra, expected) in [("", BAD_ROW), ("2048 0 demo 0 0 0 R 00:01 task\n", "2048")] {
        let width = LIMIT - prefix.len() - extra.len() - 1;
        let mut output = format!("{prefix}{extra}{partial:>width$}\n");
        assert_eq!(output.len(), LIMIT);
        assert!(Process::parse_output(&output, 0).unwrap_err().contains(expected));
        output.pop();
        output.push('x');
        assert!(Process::parse_output(&output, 0).unwrap_err().contains("格式异常"));
        output.push('\n');
        assert!(Process::parse_output(&output, 0).unwrap_err().contains("512 KiB"));
    }
}

const DIAGNOSTICS: [(&str, i32); 8] = [
    ("ps: not found", 127), ("ps: command not found", 127),
    ("timeout", 124), ("timed out", 124),
    ("permission denied", 126), ("operation not permitted", 126),
    ("broken pipe", 255), ("connection closed", 255),
];

#[test]
fn partial_words_do_not_mask_later_diagnostics() {
    let generic = Process::parse_output("", 1).unwrap_err();
    for (phrase, code) in DIAGNOSTICS {
        let next = if code == 126 { "broken pipe" } else { "permission denied" };
        let expected = Process::parse_output(next, 1).unwrap_err();
        for word in ["ry", "_", "7", "组", "٤"] {
            for decoy in [format!("{phrase}{word}"), format!("{word}{phrase}")] {
                assert_eq!(Process::parse_output(&decoy, 1).unwrap_err(), generic, "{decoy}");
                let output = format!("{decoy}\n{next}\n");
                assert_eq!(Process::parse_output(&output, 1).unwrap_err(), expected);
            }
        }
    }
}

#[test]
fn whole_diagnostics_can_follow_a_decoy_on_the_same_line_but_cannot_span_lines() {
    let generic = Process::parse_output("", 1).unwrap_err();
    for (phrase, code) in DIAGNOSTICS {
        let expected = Process::parse_output("", code).unwrap_err();
        let line = format!("{phrase}x: {}。", phrase.to_ascii_uppercase());
        assert_eq!(Process::parse_output(&line, 1).unwrap_err(), expected);
        for split in 1..phrase.len() {
            let (left, right) = phrase.split_at(split);
            let output = format!("{left}\n{right}");
            assert_eq!(Process::parse_output(&output, 1).unwrap_err(), generic);
        }
    }
}

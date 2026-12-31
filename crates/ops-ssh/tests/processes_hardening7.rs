//! Complete or interrupted procps-ng snapshots, all constructed in memory.
use ops_ssh::Process;
use serde_json::json;

const HEADER: &str = "PID PPID USER CPU MEM RSS STAT ETIME COMM\n";
const FIRST: &str = "1 0 demo 0 0 0 S 00:01 first\n";
const BAD_ROW: &str = "进程字段缺失、异常或过长，未更新进程列表";
const LIMIT: usize = 512 * 1024;

fn names(user: &str, comm: &str) -> String {
    format!("{HEADER}{FIRST}2 1 {user} 0 0 0 S 00:02 {comm}\n3 1 demo 0 0 0 R 00:03 last\n")
}

fn ending_in(bytes: usize, suffix: &str) -> String {
    "x".repeat(bytes - suffix.len()) + suffix
}

#[test]
fn noncharacters_cannot_supply_or_end_either_name() {
    let plane_ends = (0..=16).flat_map(|plane| {
        [0xfffe, 0xffff].map(|low| char::from_u32((plane << 16) | low).unwrap())
    });
    for c in ('\u{fdd0}'..='\u{fdef}').chain(plane_ends) {
        let suffix = c.to_string();
        for output in [
            names(&suffix, "task"),
            names("demo", &suffix),
            names(&ending_in(64, &suffix), "task"),
            names("demo", &ending_in(255, &suffix)),
        ] {
            assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW, "U+{:X}", c as u32);
        }
    }
}

#[test]
fn adjacent_scalars_and_literal_escapes_count_at_the_original_byte_width() {
    for plane in 0..=16 {
        let last = char::from_u32((plane << 16) | 0xfffd).unwrap();
        let suffix = format!("\u{fdcf}\u{fdf0}\\uFFFF{last}");
        let user = ending_in(64, &suffix);
        let comm = ending_in(255, &suffix);
        let rows = json!(Process::parse_output(&names(&user, &comm), 0).unwrap());
        assert_eq!(rows[1]["user"], user);
        assert_eq!(rows[1]["name"], comm);
        for output in [names(&format!("{user}x"), &comm), names(&user, &format!("{comm} "))] {
            assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW);
        }
    }
}

#[test]
fn a_bare_cr_ends_a_truncated_process_before_a_diagnostic() {
    let cut = format!("{HEADER}{FIRST}2 1 timeout 0 0 0 R 00:02 ps: not found");
    for (phrase, code) in [
        ("ps: not found", 127), ("ps: command not found", 127),
        ("timeout", 124), ("timed out", 124),
        ("permission denied", 126), ("operation not permitted", 126),
        ("broken pipe", 255), ("connection closed", 255),
    ] {
        let expected = Process::parse_output("", code).unwrap_err();
        let output = format!("{cut}\r{phrase} fixture-only");
        assert_eq!(Process::parse_output(&output, 1).unwrap_err(), expected, "{phrase}");
        let output = format!("{cut}\r{phrase}\n");
        assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW);
    }
}

#[test]
fn a_process_after_cr_cannot_supply_a_diagnostic_or_override_an_earlier_one() {
    let cut = "0000000002 1 timeout 0 0 0 R 00:02 ps: not found";
    let generic = Process::parse_output("", 1).unwrap_err();
    let denied = Process::parse_output("", 126).unwrap_err();
    for prefix in ["warning", "timed\rout", "ps: not\rfound"] {
        let output = format!("{prefix}\r{cut}");
        assert_eq!(Process::parse_output(&output, 1).unwrap_err(), generic);
        let output = format!("{prefix}\rpermission denied\r{cut}\r\n");
        assert_eq!(Process::parse_output(&output, 1).unwrap_err(), denied);
    }
}

#[test]
fn only_two_in_range_ids_suppress_a_diagnostic_after_cr() {
    let row = |ids: &str| format!("{ids} timeout 0 0 0 S 00:00 job\n");
    let valid = row("2147483647 2147483646");
    let warning = "fixture-only\r";
    let generic = Process::parse_output("", 1).unwrap_err();
    let timeout = Process::parse_output("", 124).unwrap_err();
    assert_eq!(Process::parse_output(&format!("{HEADER}{valid}"), 0).unwrap().len(), 1);
    assert_eq!(Process::parse_output(&format!("{warning}{valid}"), 1).unwrap_err(), generic);
    for ids in [
        "2147483648 1", "1 2147483648", "-1 0", "1 -1",
        "00000000001 0", "1 00000000000",
    ] {
        let bad = row(ids);
        assert_eq!(Process::parse_output(&format!("{HEADER}{bad}"), 0).unwrap_err(), BAD_ROW);
        assert_eq!(Process::parse_output(&format!("{warning}{bad}"), 1).unwrap_err(), timeout);
    }
}

#[test]
fn a_duplicate_at_the_line_limit_is_validated_before_a_later_bad_row() {
    let mut prefix = HEADER.to_owned();
    for pid in 1..=2047 {
        prefix.push_str(&format!("{pid} 0 demo 0 0 0 S 00:01 first\n"));
    }
    let duplicate = "0000000001 0 demo 0 0 0 S 00:01";
    let row = |suffix: &str, width: usize| {
        let name = ending_in(255, suffix);
        let padding = " ".repeat(width - duplicate.len() - 1 - name.len());
        format!("{padding}{duplicate} {name}\n")
    };
    let valid = row("a\u{fffd}b", 1024);
    let repeated = format!("{prefix}{valid}3 1 truncated\n");
    assert!(Process::parse_output(&repeated, 0).unwrap_err().contains("重复 PID"));
    for bad in [row("a\u{ffff}b", 1024), row("a\u{fffd}b", 1025)] {
        let last = format!("{prefix}{bad}");
        assert_eq!(Process::parse_output(&last, 0).unwrap_err(), BAD_ROW);
        let extra = format!("{prefix}2048 0 demo 0 0 0 S 00:01 first\n{bad}");
        assert!(Process::parse_output(&extra, 0).unwrap_err().contains("2048"));
    }
}

#[test]
fn empty_diagnostic_lines_do_not_turn_a_bare_cr_into_successful_framing() {
    let generic = Process::parse_output("", 1).unwrap_err();
    for blank in ["", "\r", "\r\r\n\r"] {
        assert!(Process::parse_output(blank, 0).unwrap_err().contains("未返回"));
        assert_eq!(Process::parse_output(blank, 1).unwrap_err(), generic);
        let output = format!("{HEADER}{blank}");
        assert_eq!(Process::parse_output(&output, 1).unwrap_err(), generic);
        if blank.is_empty() {
            assert!(Process::parse_output(&output, 0).unwrap().is_empty());
        } else {
            assert!(Process::parse_output(&output, 0).is_err());
        }
    }
}

#[test]
fn wire_limit_precedes_both_exit_code_and_cr_diagnostics() {
    let tail = "\rpermission denied";
    let mut output = String::from("2 1 timeout 0 0 0 S 00:01 ");
    output.push_str(&"x".repeat(LIMIT - output.len() - tail.len()));
    output.push_str(tail);
    assert_eq!(output.len(), LIMIT);
    for (code, expected) in [(1, 126), (255, 255)] {
        assert_eq!(
            Process::parse_output(&output, code).unwrap_err(),
            Process::parse_output("", expected).unwrap_err()
        );
    }
    output.push('\n');
    for code in [1, 255] {
        assert!(Process::parse_output(&output, code).unwrap_err().contains("512 KiB"));
    }
}

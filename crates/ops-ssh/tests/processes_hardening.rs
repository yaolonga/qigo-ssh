//! Invented procps-ng snapshots only. No shell, SSH channel or host process list.
use ops_ssh::Process;
use serde_json::json;

const HEADER: &str = "  PID  PPID USER    CPU MEM RSS STAT   ETIME COMM\n";
const FIRST: &str = "7 0 demo 3.5 0.1 128 S 00:01 sample worker\n";
const FIELDS: [&str; 9] = ["42", "7", "guest", "1.2", "0", "4096", "Sl", "03:45", "job"];

fn reject_field(index: usize, value: &str) {
    let mut fields = FIELDS;
    fields[index] = value;
    let output = format!("{HEADER}{FIRST}{}\n", fields.join(" "));
    let error = Process::parse_output(&output, 0).unwrap_err();
    assert_eq!(error, "进程字段缺失、异常或过长，未更新进程列表");
}

#[test]
fn only_a_complete_successful_header_can_return_an_empty_snapshot() {
    assert!(Process::parse_output(HEADER, 0).unwrap().is_empty());
    assert!(Process::parse_output(HEADER, 1).is_err());
    for output in ["", "\n", "   \n", "\u{3000}", HEADER.trim_end(), FIRST] {
        assert!(Process::parse_output(output, 0).is_err());
    }
    for output in [
        HEADER.replace("COMM", "ARGS"),
        HEADER.replace("CPU MEM", "MEM CPU"),
        HEADER.replace('\n', "\r\n"),
        format!("{HEADER}{HEADER}"),
        format!("{HEADER}{FIRST}\n"),
        format!("{HEADER}{FIRST}{}", FIELDS.join(" ")),
    ] {
        assert!(Process::parse_output(&output, 0).is_err());
    }
}

#[test]
fn preserves_order_unicode_spaces_and_all_nine_fields() {
    let name = "构建  worker 🧑‍💻 e\u{301}\u{a0}v2 ";
    let output = format!(
        "{HEADER}{FIRST}   42   7   测试组   326.5  100.0  2048 Rl+  12-23:59:59  {name}\n"
    );
    let rows = Process::parse_output(&output, 0).unwrap();
    assert_eq!(json!(rows), json!([
        {"pid":7, "ppid":0, "user":"demo", "cpu":3.5, "memory":0.1, "rssKib":128,
         "stat":"S", "elapsed":"00:01", "name":"sample worker"},
        {"pid":42, "ppid":7, "user":"测试组", "cpu":326.5, "memory":100.0, "rssKib":2048,
         "stat":"Rl+", "elapsed":"12-23:59:59", "name":name}
    ]));
}

#[test]
fn percentages_are_unsigned_decimals_and_only_memory_is_capped_at_100() {
    let output = format!("{HEADER}1 0 1001 99999999.9 100 0 S 00:00 job\n");
    let rows = Process::parse_output(&output, 0).unwrap();
    assert_eq!(json!(rows)[0]["cpu"], 99_999_999.9);
    for index in [3, 4] {
        for bad in [
            "-", "NaN", "inf", "-inf", "abc", "1e2", "0x10", "+1", "-0", "-0.1", "1,2",
            ".5", "1.", "1.00", "１", "000000000",
        ] {
            reject_field(index, bad);
        }
    }
    for bad in ["100.1", "101", "99999999.9"] {
        reject_field(4, bad);
    }
}

#[test]
fn pid_and_parent_are_decimal_and_only_the_parent_can_be_zero() {
    let output = format!(
        "{HEADER}2147483647 0000000000 demo 0 0 0 I 00:00 parent\n\
         0000000001 2147483647 demo 0 0 0 S 00:00 child\n"
    );
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["pid"], i32::MAX);
    assert_eq!(rows[0]["ppid"], 0);
    assert_eq!(rows[1]["pid"], 1);
    assert_eq!(rows[1]["ppid"], i32::MAX);
    for index in [0, 1] {
        for bad in ["-1", "+1", "2.0", "x", "１", "00000000001", "2147483648", "4294967296"] {
            reject_field(index, bad);
        }
    }
    reject_field(0, "0");
    reject_field(0, "0000000000");
}

#[test]
fn duplicate_numeric_pids_reject_the_snapshot_even_when_nonadjacent() {
    let valid = format!("{HEADER}{FIRST}{}\n", FIELDS.join(" "));
    for pid in ["7", "0000000007"] {
        let output = format!("{valid}{pid} 42 other 0 0 0 D 00:00 another job\n");
        let error = Process::parse_output(&output, 0).unwrap_err();
        assert_eq!(error, "进程列表出现重复 PID，未更新列表");
    }
    assert_eq!(Process::parse_output(&valid, 0).unwrap().len(), 2);
}

#[test]
fn rss_elapsed_and_stat_keep_their_wire_format_and_bounds() {
    let output = format!("{HEADER}1 0 demo 0 0 9007199254740991 tNsl+ 99999999-23:59:59 job\n");
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["rssKib"], 9_007_199_254_740_991_u64);
    assert_eq!(rows[0]["stat"], "tNsl+");
    assert_eq!(rows[0]["elapsed"], "99999999-23:59:59");
    for bad in ["-1", "1.1", "NaN", "9007199254740992", "00000000000000000"] {
        reject_field(5, bad);
    }
    for bad in ["?", "r", "RZ", "S!", "Sl+l", "S<NLsl++"] {
        reject_field(6, bad);
    }
    for bad in ["1:23", "00:60", "60:00", "24:00:00", "1-01:23", "100000000-00:00:00"] {
        reject_field(7, bad);
    }
}

#[test]
fn user_and_comm_have_independent_utf8_byte_limits() {
    let user = "甲".repeat(21) + "a";
    let name = "文".repeat(85);
    let output = format!("{HEADER}42 0 {user} 0 0 0 D 00:00 {name}\n");
    assert_eq!(Process::parse_output(&output, 0).unwrap().len(), 1);
    reject_field(2, &(user + "x"));
    reject_field(2, "two\u{a0}words");
    reject_field(8, &(name + "x"));
    reject_field(8, "   \u{3000}");
}

#[test]
fn padding_counts_towards_the_line_limit_in_bytes_excluding_lf() {
    let padded = |line: &str| " ".repeat(1024 - line.len()) + line;
    let header = padded(HEADER.trim_end());
    let row = padded("42 7 test 0 0 0 I 00:01 任务");
    let output = format!("{header}\n{row}\n");
    assert_eq!(Process::parse_output(&output, 0).unwrap().len(), 1);
    for oversized in [
        format!(" {header}\n"),
        format!("{HEADER}{FIRST} {row}\n"),
        format!("{HEADER}{FIRST}{}\n", row.replace("7 test", "7  test")),
    ] {
        assert!(Process::parse_output(&oversized, 0).is_err());
    }
}

#[test]
fn total_bytes_and_process_count_have_independent_limits() {
    // 2,048 ASCII lines including the header, each 256 bytes including LF.
    let mut output = format!("{HEADER:>256}");
    for pid in 1..=2047 {
        let row = format!("{pid} 0 demo 0 0 0 S 00:00 job\n");
        output.push_str(&format!("{row:>256}"));
    }
    assert_eq!(output.len(), 512 * 1024);
    assert_eq!(Process::parse_output(&output, 0).unwrap().len(), 2047);
    output.insert(0, ' ');
    assert!(Process::parse_output(&output, 0).unwrap_err().contains("512 KiB"));

    let mut compact = output.trim_start().to_owned();
    compact.push_str("2048 0 demo 0 0 0 S 00:00 job\n");
    assert_eq!(Process::parse_output(&compact, 0).unwrap().len(), 2048);
    compact.push_str("2049 0 demo 0 0 0 S 00:00 job\n");
    assert!(Process::parse_output(&compact, 0).unwrap_err().contains("2048"));
}

#[test]
fn rejects_controls_even_at_column_boundaries_and_in_comm() {
    for c in [
        '\0', '\t', '\n', '\r', '\x1b', '\x7f', '\u{85}', '\u{9f}', '\u{061c}', '\u{200e}',
        '\u{200f}', '\u{2028}', '\u{2029}', '\u{202a}', '\u{202e}', '\u{2066}', '\u{2069}',
        '\u{200b}', '\u{2060}', '\u{feff}',
    ] {
        for output in [
            format!("{c}{HEADER}"),
            format!("{HEADER}{c}{FIRST}"),
            format!("{HEADER}{FIRST}42 7 u{c}ser 0 0 0 S 00:00 job\n"),
            format!("{HEADER}{FIRST}42 7 user 0 0 0 S 00:00 task{c}name\n"),
        ] {
            assert!(Process::parse_output(&output, 0).is_err(), "U+{:04X}", c as u32);
        }
    }
}

#[test]
fn nonzero_exit_never_returns_rows_or_echoes_remote_text() {
    let output = format!("{HEADER}{FIRST}fixture-diagnostic\n");
    for (code, expected) in [(1, "失败"), (124, "超时"), (126, "权限"), (127, "找不到"), (255, "断开")] {
        let error = Process::parse_output(&output, code).unwrap_err();
        assert!(error.contains(expected));
        for marker in ["fixture-diagnostic", "demo", "sample worker", "comm=COMM"] {
            assert!(!error.contains(marker));
        }
    }
}

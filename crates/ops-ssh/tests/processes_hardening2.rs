//! Synthetic output from the fixed nine-column query. Never run ps or open SSH.
use ops_ssh::Process;
use serde_json::json;

const HEADER: &str = "PID PPID USER CPU MEM RSS STAT ETIME COMM\n";
const FIRST: &str = "12 0 demo 1.0 0.1 128 S 00:01 first job\n";

// A bad middle row must discard the snapshot without echoing any field.
fn reject_row(row: &str) {
    let output = format!("{HEADER}{FIRST}{row}\n35 12 demo 0 0 0 S 00:02 last job\n");
    assert_eq!(
        Process::parse_output(&output, 0).err().as_deref(),
        Some("进程字段缺失、异常或过长，未更新进程列表")
    );
}

#[test]
fn comm_treats_quotes_backslashes_and_unicode_as_literal_text() {
    for name in [
        r#"工具  "two  words" '三 四' \tail  "#,
        "未闭合的 '引号  10 0 Z 00:00",
        "می\u{200c}روم\u{3000}\"🧑\u{200d}💻\"  e\u{301}",
    ] {
        let output = format!("{HEADER}27 12 demo 0 0 0 R 03:04   {name}\n{FIRST}");
        let rows = json!(Process::parse_output(&output, 0).unwrap());
        assert_eq!(rows[0]["name"], name);
        assert_eq!(rows[1]["pid"], 12);
    }
}

#[test]
fn whitespace_and_joiners_alone_do_not_supply_a_comm() {
    for name in ["\u{200c}", "\u{200d}", "  \u{200d}\u{3000} \u{200c}\u{a0}"] {
        reject_row(&format!("27 12 demo 0 0 0 S 00:00 {name}"));
    }
}

#[test]
fn a_process_cannot_be_its_own_parent_even_with_different_padding() {
    for pair in ["27 27", "0000000027 27", "27 0000000027", "2147483647 2147483647"] {
        reject_row(&format!("{pair} demo 0 0 0 S 00:00 child"));
    }
}

#[test]
fn a_shared_parent_can_arrive_later_or_be_absent() {
    let output = format!(
        "{HEADER}7 0000000042 demo 0 0 0 S 00:01 child\n\
         8 42 demo 0 0 0 S 00:01 sibling\n\
         42 900 demo 0 0 0 S 00:02 parent\n"
    );
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["ppid"], 42);
    assert_eq!(rows[1]["ppid"], 42);
    assert_eq!(rows[2]["ppid"], 900);
}

#[test]
fn percentage_limits_apply_before_rounding_or_removing_leading_zeroes() {
    let output = format!("{HEADER}27 12 demo 100.1 00000100.0 128 R 02:03 worker\n");
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["cpu"], 100.1);
    assert_eq!(rows[0]["memory"], 100.0);
    for pair in [
        "100000000.0 0",
        "000000001.0 0",
        "0 000000001.0",
        "0 00000100.1",
        "0 100.000000000000001",
        "99.99 0",
    ] {
        reject_row(&format!("27 12 demo {pair} 128 R 02:03 worker"));
    }
}

#[test]
fn zombie_stat_and_defunct_text_are_independent() {
    let output = format!(
        "{HEADER}27 12 demo 0 0 0 Z 00:00 child\n\
         28 12 demo 1.2 0 0 Zs+ 00:12 exited job <defunct>\n\
         29 12 demo 0 0 128 S 00:13 label <defunct>\n"
    );
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["stat"], "Z");
    assert_eq!(rows[0]["name"], "child");
    assert_eq!(rows[1]["stat"], "Zs+");
    assert_eq!(rows[1]["name"], "exited job <defunct>");
    assert_eq!(rows[1]["rssKib"], 0);
    assert_eq!(rows[2]["stat"], "S");
}

#[test]
fn a_defunct_suffix_does_not_excuse_malformed_stat() {
    for stat in ["z", "ZZ", "Z+Z", "Zs+s", "Z?", "Z＋"] {
        reject_row(&format!("27 12 demo 0 0 0 {stat} 00:00 child <defunct>"));
    }
}

#[test]
fn no_header_prefix_can_pass_as_an_empty_snapshot() {
    let columns = HEADER.strip_suffix('\n').unwrap();
    for end in 0..columns.len() {
        let prefix = &columns[..end];
        for output in [prefix.to_owned(), format!("{prefix}\n")] {
            assert!(Process::parse_output(&output, 0).is_err(), "cut at {end}");
        }
    }
    for output in ["\r\n \u{a0}\n", "\u{feff}\n", "\u{200d}\n\n"] {
        assert!(Process::parse_output(output, 0).is_err());
    }
}

#[test]
fn every_incomplete_final_row_fails_at_utf8_boundaries() {
    let fields = "27 12 测试组 123.4 0.0 0 Z+ 00:01   ";
    let row = format!("{fields}任务 \"阶段 二\" 🧑\u{200d}💻\n");
    for (end, _) in row.char_indices().skip(1) {
        let prefix = &row[..end];
        let output = format!("{HEADER}{FIRST}{prefix}");
        assert!(Process::parse_output(&output, 0).is_err(), "cut at {end}");
        if end <= fields.len() {
            reject_row(prefix);
        }
    }
    let output = format!("{HEADER}{FIRST}{row}");
    assert_eq!(Process::parse_output(&output, 0).unwrap().len(), 2);
}

#[test]
fn quoted_comm_counts_trailing_spaces_and_never_clips_a_long_name() {
    let name = format!("\"{}\" ", "文".repeat(84));
    assert_eq!(name.len(), 255);
    let fields = "27 12 demo 0 0 0 S 00:01";
    let output = format!("{HEADER}{fields} {name}\n");
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["name"], name);
    reject_row(&format!("{fields} {name} "));
    reject_row(&format!("{fields} {}🧑", "a".repeat(252)));
    reject_row(&format!("{fields} \"{}\"", "long job ".repeat(8192)));
}

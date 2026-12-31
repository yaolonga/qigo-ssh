//! Synthetic nine-column snapshots. No SSH channel or local ps invocation.
use ops_ssh::Process;
use serde_json::json;

const HEADER: &str = "PID PPID USER CPU MEM RSS STAT ETIME COMM\n";
const FIRST: &str = "1 0 demo 0 0 0 S 00:00 first\n";
const FIELDS: [&str; 9] = ["27", "1", "demo", "1.5", "0", "42", "S", "00:05", "task"];
const BAD_ROW: &str = "进程字段缺失、异常或过长，未更新进程列表";
const BYTE_LIMIT: usize = 512 * 1024;

fn reject_row(row: &str) {
    let output = format!("{HEADER}{FIRST}{row}\n28 1 demo 0 0 0 S 00:01 last\n");
    assert_eq!(Process::parse_output(&output, 0).unwrap_err(), BAD_ROW);
}

fn reject_field(index: usize, value: &str) {
    let mut fields = FIELDS;
    fields[index] = value;
    reject_row(&fields.join(" "));
}

const BLANKS: [char; 5] = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{2800}'];

#[test]
fn fillers_and_blank_braille_cannot_supply_a_user_or_comm() {
    for c in BLANKS {
        for index in [2, 8] {
            reject_field(index, &c.to_string());
            reject_field(index, &format!("\u{200d}{c}\u{fe0f}"));
        }
    }
    reject_field(8, "\u{3000}\u{115f}\u{1160} \u{2800}\u{200c}");
}

#[test]
fn fillers_in_text_are_kept_and_count_towards_both_byte_limits() {
    let blanks: String = BLANKS.into_iter().collect();
    let user = format!("{blanks}{}a", "组".repeat(16));
    let name = format!("{}{} {blanks}", "作".repeat(77), "🧑".repeat(2));
    assert_eq!((user.len(), name.len()), (64, 255));
    let output = format!("{HEADER}27 1 {user} 0 0 0 S 00:01 {name}\n");
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["user"], user);
    assert_eq!(rows[0]["name"], name);
    reject_field(2, &format!("{user}x"));
    reject_field(8, &format!("{name}x"));
}

#[test]
fn only_ascii_spaces_can_separate_the_first_eight_columns() {
    for split in 1..FIELDS.len() {
        let left = FIELDS[..split].join(" ");
        let right = FIELDS[split..].join(" ");
        for c in ['\x0b', '\x0c', '\x1e', '\u{84}', '\u{a0}', '\u{2007}', '\u{202f}', '\u{3000}'] {
            reject_row(&format!("{left}{c}{right}"));
        }
    }
}

#[test]
fn a_nonzero_exit_cannot_turn_empty_or_cut_output_into_a_snapshot() {
    let cut = format!("{HEADER}{FIRST}27 1 demo 0 0 0 S 00:01 截断");
    let generic = Process::parse_output("", 1).unwrap_err();
    for code in [i32::MIN, -1, 256, 65_536, i32::MAX] {
        for output in ["", HEADER, &cut] {
            assert_eq!(Process::parse_output(output, code).unwrap_err(), generic);
        }
    }
}

#[test]
fn empty_payloads_still_obey_the_byte_limit_before_exit_or_whitespace_checks() {
    let exact = "\u{3000}".repeat(BYTE_LIMIT / 3) + " \n";
    assert_eq!(exact.len(), BYTE_LIMIT);
    assert!(Process::parse_output(&exact, 0).unwrap_err().contains("未返回"));
    assert!(Process::parse_output(&exact, 124).unwrap_err().contains("超时"));
    let over = format!(" {exact}");
    for code in [0, 124] {
        assert!(Process::parse_output(&over, code).unwrap_err().contains("512 KiB"));
    }
}

#[test]
fn padded_numeric_widths_and_six_distinct_stat_flags_can_coexist() {
    let fields = [
        "0000000027", "0000000001", "demo", "00000000.1", "00000000.0",
        "0000000000000042", "S<NLsl+", "00000001-23:59:59", "task",
    ];
    let output = format!("{HEADER}{}\n", fields.join(" "));
    let rows = json!(Process::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0], json!({
        "pid": 27, "ppid": 1, "user": "demo", "cpu": 0.1, "memory": 0.0,
        "rssKib": 42, "stat": "S<NLsl+", "elapsed": "00000001-23:59:59", "name": "task"
    }));
    for index in [0, 1, 3, 4, 5, 7] {
        reject_field(index, &format!("0{}", fields[index]));
    }
    for flag in "<NLsl+".chars() {
        reject_field(6, &format!("{}{flag}", fields[6]));
    }
}

#[test]
fn signed_underflow_and_oversized_clock_components_never_round_to_valid_values() {
    for index in [3, 4] {
        for value in ["-0.0", "-1e-999", "1e999", "0.１", "0.١", "0.0000000000000000001"] {
            reject_field(index, value);
        }
    }
    for clock in ["-0", "−0", "60", "18446744073709551616", &"0".repeat(900)] {
        reject_field(7, &format!("99999999-{clock}:59:59"));
        reject_field(7, &format!("99999999-23:{clock}:59"));
        reject_field(7, &format!("99999999-23:59:{clock}"));
    }
}

// Adjust only the penultimate row's padding to keep the total byte count fixed.
fn snapshot(count: usize, last_len: usize, total: usize) -> String {
    let mut output = format!("{HEADER:>1025}");
    for pid in 1..count - 1 {
        let row = format!("{pid} 0 demo 0 0 0 S 00:01 task\n");
        output.push_str(&format!("{row:>255}"));
    }
    let balance = total - output.len() - last_len - 1;
    let row = format!("{} 0 demo 0 0 0 S 00:01 task\n", count - 1);
    output.push_str(&format!("{row:>balance$}"));
    let last = "2147483647 0 组 99999999.9 100.0 9007199254740991 R 59:59 任务🧑";
    output.push_str(&" ".repeat(last_len - last.len()));
    output.push_str(last);
    output.push('\n');
    assert_eq!(output.len(), total);
    assert_eq!(output.lines().count(), count + 1);
    assert_eq!(output.lines().next_back().unwrap().len(), last_len);
    output
}

#[test]
fn combined_limits_allow_exact_values_and_reject_one_extra_byte_or_row() {
    let exact = snapshot(2048, 1024, BYTE_LIMIT);
    let rows = Process::parse_output(&exact, 0).unwrap();
    assert_eq!(rows.len(), 2048);
    let last = json!(rows.last().unwrap());
    assert_eq!(last["pid"], i32::MAX);
    assert_eq!(last["rssKib"], (1_u64 << 53) - 1);
    assert_eq!(last["name"], "任务🧑");
    for (count, len, total, expected) in [
        (2048, 1025, BYTE_LIMIT, BAD_ROW),
        (2049, 1024, BYTE_LIMIT, "2048"),
        (2048, 1024, BYTE_LIMIT + 1, "512 KiB"),
    ] {
        let output = snapshot(count, len, total);
        assert!(Process::parse_output(&output, 0).unwrap_err().contains(expected));
    }
}

#[test]
fn duplicate_or_unterminated_last_row_still_fails_at_the_exact_byte_limit() {
    let exact = snapshot(2048, 1024, BYTE_LIMIT);
    let duplicate = exact.replace("2147483647", "0000000001");
    assert_eq!(duplicate.len(), BYTE_LIMIT);
    assert!(Process::parse_output(&duplicate, 0).unwrap_err().contains("重复 PID"));
    let cut = snapshot(2048, 1024, BYTE_LIMIT + 1);
    assert_eq!(&cut[BYTE_LIMIT..], "\n");
    assert!(Process::parse_output(&cut[..BYTE_LIMIT], 0).unwrap_err().contains("格式异常"));
}

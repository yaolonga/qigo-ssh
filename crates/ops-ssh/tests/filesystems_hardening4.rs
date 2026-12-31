//! In-memory replies to the fixed df query. No local command or SSH session.
use ops_ssh::Filesystem;
use serde_json::json;

const HEADER: &str = "Filesystem 1024-blocks Used Available Capacity Mounted on\n";
const END: &str = "HARBOR_DISKS_END\n";
const FIRST: &str = "盘 8 4 4 50% /数据";
const BAD_ROW: &str = "文件系统字段异常或超限，来源和挂载点不能含空白字符，未更新列表";

fn snapshot(rows: &str) -> String {
    format!("{HEADER}{rows}\n{END}")
}

#[track_caller]
fn reject_middle(row: &str) {
    let output = snapshot(&format!("{FIRST}\n{row}\ntmpfs 1 0 1 0% /run"));
    assert_eq!(Filesystem::parse_output(&output, 0).unwrap_err(), BAD_ROW);
}

#[test]
fn khmer_and_hieroglyph_controls_cannot_hide_in_sources() {
    for c in ('\u{17b4}'..='\u{17b5}').chain('\u{13430}'..='\u{1343f}') {
        reject_middle(&format!("本{c}地 8 4 4 50% /备份"));
    }
}

#[test]
fn khmer_and_hieroglyph_controls_cannot_disguise_an_existing_mount() {
    for c in ('\u{17b4}'..='\u{17b5}').chain('\u{13430}'..='\u{1343f}') {
        reject_middle(&format!("盘 8 4 4 50% /数{c}据"));
    }
}

#[test]
fn neighboring_characters_and_literal_escape_text_remain_distinct_mount_keys() {
    let name = "ខ\u{17b3}\u{17b6}\u{1342f}\u{13440}";
    let paths = [format!("/{name}"), format!(r"/{name}\u17b4"), format!(r"/{name}\U00013430")];
    let rows = paths.iter().map(|path| format!("{name} 1 0 1 0% {path}"))
        .collect::<Vec<_>>().join("\n");
    let parsed = json!(Filesystem::parse_output(&snapshot(&rows), 0).unwrap());
    for (i, path) in paths.iter().enumerate() {
        assert_eq!(parsed[i]["source"], name);
        assert_eq!(parsed[i]["mountPoint"], path.as_str());
    }
    let repeated = format!("{rows}\nother 0001 01 00 100% {}", paths[1]);
    assert_eq!(Filesystem::parse_output(&snapshot(&repeated), 0).unwrap_err(),
               "文件系统列表包含重复挂载点，未更新列表");
}

#[test]
fn empty_reply_missing_records_and_blank_record_are_distinguished() {
    let error = |text: &str| Filesystem::parse_output(text, 0).unwrap_err();
    assert_eq!(error(""), "未收到完整的文件系统列表，请检查 df 或连接状态");
    let padded = HEADER.replace(' ', "   ");
    assert_eq!(error(&format!("{padded}{END}")), "远端未返回文件系统记录，请检查 df 输出");
    for rows in ["".to_owned(), format!("\n{FIRST}"), format!("{FIRST}\n")] {
        assert_eq!(error(&snapshot(&rows)), BAD_ROW);
    }
}

#[test]
fn intact_tail_cannot_rescue_a_missing_prefix_or_damaged_header() {
    let output = snapshot(FIRST);
    for (cut, _) in output.char_indices().skip(1) {
        assert!(Filesystem::parse_output(&output[cut..], 0).is_err(), "cut {cut}");
    }
    // Losing any one byte of the minimal ASCII header, including its LF,
    // must invalidate the reply even when all data and the marker survive.
    for i in 0..HEADER.len() {
        let mut damaged = output.clone();
        damaged.remove(i);
        assert!(Filesystem::parse_output(&damaged, 0).is_err(), "byte {i}");
    }
}

fn padded(line: &str, bytes: usize) -> String {
    line.replacen(' ', &" ".repeat(bytes - line.len() + 1), 1)
}

#[test]
fn shifting_padding_into_either_name_cannot_bypass_the_byte_limit() {
    let source = "é".repeat(2048);
    let mount = format!("/{}x", "é".repeat(2047));
    let line = |src: &str, path: &str| padded(&format!("{src} 2 1 1 50% {path}"), 16 * 1024);
    let row = line(&source, &mount);
    assert_eq!((source.len(), mount.len(), row.len()), (4096, 4096, 16384));
    let parsed = json!(Filesystem::parse_output(&snapshot(&row), 0).unwrap());
    assert_eq!(parsed[0]["source"], source);
    assert_eq!(parsed[0]["mountPoint"], mount);
    reject_middle(&line(&format!("{source}x"), &mount));
    reject_middle(&line(&source, &format!("{mount}x")));
    reject_middle(&padded(&row, 16 * 1024 + 1));
}

#[test]
fn row_and_output_limits_can_coincide_and_fail_independently() {
    const LIMIT: usize = 512 * 1024;
    let mut prefix = HEADER.to_owned();
    // Each row including LF uses 256 bytes. The last slot also pays for framing.
    for i in 1..2048 {
        prefix.push_str(&padded(&format!("盘 1 0 1 0% /卷/{i}"), 255));
        prefix.push('\n');
    }
    let remaining = LIMIT - prefix.len() - END.len() - 1;
    let finish = |extra: &str, bytes| {
        let last = padded(FIRST, bytes - extra.len());
        format!("{prefix}{extra}{last}\n{END}")
    };
    let full = finish("", remaining);
    assert_eq!(full.len(), LIMIT);
    let rows = Filesystem::parse_output(&full, 0).unwrap();
    assert_eq!(rows.len(), 2048);
    assert_eq!(json!(rows.last().unwrap())["mountPoint"], "/数据");

    let too_many = finish("disk 1 0 1 0% /extra\n", remaining);
    assert_eq!(too_many.len(), LIMIT);
    assert!(Filesystem::parse_output(&too_many, 0).unwrap_err().contains("2048"));
    let too_long = finish("", remaining + 1);
    assert_eq!(too_long.len(), LIMIT + 1);
    assert!(Filesystem::parse_output(&too_long, 0).unwrap_err().contains("512 KiB"));
}

#[test]
fn every_numeric_field_counts_leading_zeros_and_rejects_a_minus_within_width() {
    let fields = ["0000000000000002", "0000000000000001", "0000000000000001", "050"];
    let row = |values: [&str; 4]| format!("disk {}% /padded", values.join(" "));
    let parsed = json!(Filesystem::parse_output(&snapshot(&row(fields)), 0).unwrap());
    assert_eq!(parsed[0], json!({
        "source": "disk", "mountPoint": "/padded", "totalKib": 2,
        "usedKib": 1, "availableKib": 1, "usePercent": 50
    }));
    for (i, value) in fields.iter().enumerate() {
        for invalid in [format!("0{value}"), format!("-{}", &value[1..])] {
            let mut changed = fields;
            changed[i] = &invalid;
            reject_middle(&row(changed));
        }
    }
}

#[test]
fn overflow_must_not_wrap_to_otherwise_consistent_counts() {
    let modulus = 1_u128 << 64;
    // Reducing any of these numbers modulo 2^64 would restore a valid row.
    reject_middle(&format!("disk {} 1 1 50% /wrap", modulus + 2));
    reject_middle(&format!("disk 2 {} 1 50% /wrap", modulus + 1));
    reject_middle(&format!("disk 2 1 {} 50% /wrap", modulus + 1));
    reject_middle(&format!("disk 2 1 1 {}% /wrap", modulus + 50));
}

#[test]
fn a_single_rounded_kib_against_the_largest_count_still_constrains_percent() {
    let max = (1_u64 << 53) - 1;
    let small = format!("disk {max} 1 {max}");
    let large = format!("disk {max} {max} 1");
    let output = snapshot(&format!("{small} 001% /small\n{large} 100% /large"));
    let rows = json!(Filesystem::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["availableKib"], max);
    assert_eq!(rows[0]["usePercent"], 1);
    assert_eq!(rows[1]["usedKib"], max);
    assert_eq!(rows[1]["usePercent"], 100);
    reject_middle(&format!("{small} 002% /small"));
    reject_middle(&format!("{large} 099% /large"));
    // Keep the counts and ratio consistent so only the safe-integer ceiling fails.
    let beyond = max + 1;
    reject_middle(&format!("disk {beyond} 1 {beyond} 001% /small"));
    reject_middle(&format!("disk {beyond} {beyond} 1 100% /large"));
}

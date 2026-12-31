//! Synthetic snapshots only. No SSH connection or local df invocation.
use ops_ssh::Filesystem;
use serde_json::json;

const HEADER: &str = "Filesystem 1024-blocks Used Available Capacity Mounted on\n";
const END: &str = "HARBOR_DISKS_END\n";
const FIRST: &str = "disk 8 4 4 50% /数据";

fn reply(rows: &str) -> String {
    format!("{HEADER}{rows}\n{END}")
}

#[track_caller]
fn reject_last(row: &str) {
    let output = reply(&format!("{FIRST}\n{row}"));
    let error = Filesystem::parse_output(&output, 0).unwrap_err();
    assert_eq!(error, "文件系统字段异常或超限，来源和挂载点不能含空白字符，未更新列表");
}

#[test]
fn invisible_joiner_musical_controls_and_tags_cannot_hide_in_either_name() {
    for ch in ['\u{034f}', '\u{e0001}'].into_iter()
        .chain('\u{1d173}'..='\u{1d17a}')
        .chain('\u{e0020}'..='\u{e007f}')
    {
        // The second mount would otherwise look like the first one.
        reject_last(&format!("disk 8 4 4 50% /数据{ch}"));
        reject_last(&format!("di{ch}sk 8 4 4 50% /备份"));
    }
}

#[test]
fn nearby_combining_marks_musical_symbols_and_variation_selectors_survive() {
    let name = "盘\u{034e}\u{0350}\u{1d172}\u{1d17b}文\u{e0100}🛠\u{fe0f}";
    let output = reply(&format!("{name} 8 4 4 50% /{name}"));
    let rows = json!(Filesystem::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["source"], name);
    assert_eq!(rows[0]["mountPoint"], format!("/{name}"));
}

#[test]
fn record_separators_and_c1_terminal_controls_are_not_padding() {
    for ch in [
        '\x0b', '\x0c', '\x1c', '\x1d', '\x1e', '\x1f', '\u{80}', '\u{9b}', '\u{9d}', '\u{9f}',
    ] {
        reject_last(&format!("{ch}disk 8 4 4 50% /备份"));
        reject_last(&format!("disk 8 {ch}4 4 50% /备份"));
        reject_last(&format!("disk 8 4 4 50% /备份{ch}"));
    }
}

#[test]
fn empty_and_blank_replies_do_not_mask_exit_status() {
    for output in ["", "  \n\n", "\t\r\n", "\u{feff}\n", "\u{3000}\n"] {
        let timeout = Filesystem::parse_output(output, 124).unwrap_err();
        assert_eq!(timeout, "读取文件系统容量超时，请稍后手动刷新");
        for code in [-1, 256, i32::MAX] {
            let error = Filesystem::parse_output(output, code).unwrap_err();
            assert!(error.starts_with("查询文件系统容量失败"));
        }
        if !output.is_empty() {
            assert!(Filesystem::parse_output(&format!("{HEADER}{output}{END}"), 0).is_err());
        }
    }
}

#[test]
fn marker_text_is_legal_in_names_but_cannot_terminate_a_partial_snapshot() {
    let row = "HARBOR_DISKS_END 8 4 4 50% /HARBOR_DISKS_END";
    let output = reply(&format!("{FIRST}\n{row}"));
    let rows = json!(Filesystem::parse_output(&output, 0).unwrap());
    assert_eq!(rows[1]["source"], "HARBOR_DISKS_END");
    assert_eq!(rows[1]["mountPoint"], "/HARBOR_DISKS_END");
    for bad in [
        reply(&format!("{FIRST}\n{END}{row}")),
        reply(&format!("{FIRST}\nHARBOR_DISKS_\n{row}")),
        reply(&format!("{FIRST}\nHARBOR_DISKS_END\n8 4 4 50% /split")),
        format!("{HEADER}{FIRST}\n{row}\nHARBOR_DISKS_\nEND\n"),
        format!("{output}{HEADER}{FIRST}\n"),
    ] {
        assert!(Filesystem::parse_output(&bad, 0).is_err());
    }
}

#[test]
fn four_byte_scalars_must_fit_entirely_in_each_name() {
    let prefix = "x".repeat(4092);
    let source = format!("{prefix}📦");
    let mount = format!("/{}📦", &prefix[1..]);
    let output = reply(&format!("{source} 8 4 4 50% {mount}"));
    let rows = json!(Filesystem::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["source"], source);
    assert_eq!(rows[0]["mountPoint"], mount);
    reject_last(&format!("{prefix}x📦 8 4 4 50% {mount}"));
    reject_last(&format!("{source} 8 4 4 50% /{prefix}📦"));
}

#[test]
fn last_allowed_row_checks_the_entire_mount_key_even_if_counters_change() {
    let prefix = format!("/{}", "x".repeat(4091));
    let first = format!("{prefix}📦");
    let other = format!("{prefix}📧");
    let middle: String = (1..2047).map(|i| format!("disk 8 4 4 50% /{i}\n")).collect();
    let snapshot = |last: &str| {
        reply(&format!("disk 8 4 4 50% {first}\n{middle}disk 8 8 0 100% {last}"))
    };
    let rows = Filesystem::parse_output(&snapshot(&other), 0).unwrap();
    assert_eq!(rows.len(), 2048);
    assert_eq!(json!(rows.last().unwrap())["mountPoint"], other);
    let error = Filesystem::parse_output(&snapshot(&first), 0).unwrap_err();
    assert_eq!(error, "文件系统列表包含重复挂载点，未更新列表");
}

#[test]
fn signed_zero_and_non_ascii_minus_are_not_unsigned_counts() {
    for sign in ["-", "\u{2212}", "\u{ff0d}"] {
        reject_last(&format!("disk {sign}8 4 4 50% /a"));
        reject_last(&format!("disk 8 {sign}0 8 0% /a"));
        reject_last(&format!("disk 8 8 {sign}0 100% /a"));
        reject_last(&format!("disk 8 0 8 {sign}0% /a"));
    }
}

#[test]
fn all_four_numbers_reject_overflow_and_long_runs_of_leading_zeros() {
    let zeros = "0".repeat(12 * 1024);
    for n in [
        "9007199254740992", "18446744073709551615", "18446744073709551616",
        "-9223372036854775808", &zeros,
    ] {
        reject_last(&format!("disk {n} 4 4 50% /a"));
        reject_last(&format!("disk 8 {n} 8 0% /a"));
        reject_last(&format!("disk 8 8 {n} 100% /a"));
        reject_last(&format!("disk 8 0 8 {n}% /a"));
    }
    // A long total would be valid if the width check stripped leading zeros.
    reject_last(&format!("disk {zeros}8 4 4 50% /a"));
}

#[test]
fn rounded_sum_may_exceed_the_safe_integer_limit_by_exactly_one() {
    let max = (1_u64 << 53) - 1;
    let half = 1_u64 << 52;
    let output = reply(&format!("disk {max} {half} {half} 50% /a"));
    let rows = json!(Filesystem::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["totalKib"], max);
    assert_eq!(rows[0]["usedKib"], half);
    assert_eq!(rows[0]["availableKib"], half);
    reject_last(&format!("disk {max} {} {half} 51% /a", half + 1));
}

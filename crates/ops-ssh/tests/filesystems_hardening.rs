//! Complete, synthetic df replies. No SSH connection or local df invocation.
use ops_ssh::Filesystem;
use serde_json::json;

const HEADER: &str = "Filesystem     1024-blocks  Used Available Capacity Mounted on\n";
const ROOT: &str = "overlay 10000 9000 500 95% /";
const END: &str = "HARBOR_DISKS_END\n";

fn snapshot(rows: &str) -> String {
    format!("{HEADER}{rows}\n{END}")
}

// An invalid middle row must invalidate both of its valid neighbours.
#[track_caller]
fn reject_row(row: &str) {
    let output = snapshot(&format!("{ROOT}\n{row}\ntmpfs 10 0 10 0% /run"));
    let error = Filesystem::parse_output(&output, 0).unwrap_err();
    assert_eq!(error, "文件系统字段异常或超限，来源和挂载点不能含空白字符，未更新列表");
}

#[test]
fn requires_a_nonempty_snapshot_and_one_complete_final_marker() {
    let full = snapshot(ROOT);
    for output in [
        String::new(), "\n".into(), HEADER.into(), END.into(), format!("{HEADER}{END}"),
        snapshot(""), format!("{HEADER}{ROOT}\n"), format!("{HEADER}{ROOT}{END}"),
        full.trim_end().into(), format!("{full}{END}"), format!("{full}warning\n"),
        full.replace('\n', "\r\n"),
    ] {
        assert!(Filesystem::parse_output(&output, 0).is_err(), "{output:?}");
    }
}

#[test]
fn preserves_unicode_and_order_when_one_source_has_several_mounts() {
    let output = snapshot(
        "盘📦  20 0 20 0% /数据/é\n盘📦 20 20 0 100% /数据/e\u{301}\n盘📦 20 10 10 050% /备份",
    );
    let rows = Filesystem::parse_output(&output, 0).unwrap();
    assert_eq!(json!(rows), json!([
        {"source":"盘📦","mountPoint":"/数据/é","totalKib":20,"usedKib":0,"availableKib":20,"usePercent":0},
        {"source":"盘📦","mountPoint":"/数据/e\u{301}","totalKib":20,"usedKib":20,"availableKib":0,"usePercent":100},
        {"source":"盘📦","mountPoint":"/备份","totalKib":20,"usedKib":10,"availableKib":10,"usePercent":50}
    ]));
}

#[test]
fn rejects_repeated_mounts_even_when_nonadjacent_or_from_another_source() {
    for source in ["disk", "other"] {
        let output = snapshot(&format!("disk 10 1 9 10% /数据\n{ROOT}\n{source} 10 1 9 10% /数据"));
        let error = Filesystem::parse_output(&output, 0).unwrap_err();
        assert_eq!(error, "文件系统列表包含重复挂载点，未更新列表");
    }
}

#[test]
fn refuses_to_guess_column_boundaries_or_join_split_paths() {
    for row in [
        "disk 10 1 9 10% /data set", "disk 10 1 9 10% /中  文", "my disk 10 1 9 10% /mnt",
        "disk 10 1 9 10% /data ", " disk 10 1 9 10% /data", "disk 10 1 9 10% /data\nset",
        "disk 10 1 9 10% relative", "disk 10 1 9 10%", "disk 10 1 9 10% /data 20 1 19 5% /x",
    ] {
        reject_row(row);
    }
}

#[test]
fn rejects_controls_and_invisible_separators_in_either_name() {
    for ch in [
        '\0', '\t', '\r', '\x1b', '\x7f', '\u{85}', '\u{a0}', '\u{3000}', '\u{2028}', '\u{2029}',
        '\u{061c}', '\u{200f}', '\u{202e}', '\u{2066}', '\u{2069}', '\u{200b}', '\u{200c}',
        '\u{200d}', '\u{2060}', '\u{feff}',
    ] {
        reject_row(&format!("di{ch}sk 10 1 9 10% /mnt"));
        reject_row(&format!("disk 10 1 9 10% /m{ch}nt"));
    }
}

#[test]
fn requires_one_to_three_ascii_digits_and_a_single_percent_sign() {
    for token in [
        "", "-", "%", "N/A", "NaN%", "１０%", "10％", "+10%", "-1%", "10", "10%%",
        "10.0%", "0010%", "101%", "266%", "999%",
    ] {
        reject_row(&format!("disk 10 1 9 {token} /mnt"));
    }
}

#[test]
fn checks_rounding_and_reserved_space_without_recalculating_percent_from_total() {
    let output = snapshot(&format!("{ROOT}\na 3 2 2 50% /a\nb 10 1 2 34% /b"));
    let rows = json!(Filesystem::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["usePercent"], 95);
    assert_eq!(rows[1]["usePercent"], 50);
    assert_eq!(rows[2]["usePercent"], 34);
    for values in ["10000 9000 500 90%", "3 2 2 33%", "3 2 2 68%", "10 0 10 1%", "10 10 0 99%"] {
        reject_row(&format!("disk {values} /mnt"));
    }
}

#[test]
fn rejects_other_block_sizes_and_units_in_all_capacity_columns() {
    for unit in ["512-blocks", "1K-blocks", "1024-block", "Size", "MiB"] {
        let output = snapshot(ROOT).replace("1024-blocks", unit);
        assert!(Filesystem::parse_output(&output, 0).is_err());
    }
    for suffix in ["K", "KiB", "M", " GB", "B", ".0", "e0", "%"] {
        reject_row(&format!("disk 10{suffix} 1 9 10% /mnt"));
        reject_row(&format!("disk 10 1{suffix} 9 10% /mnt"));
        reject_row(&format!("disk 10 1 9{suffix} 10% /mnt"));
    }
}

#[test]
fn bounds_capacity_by_decimal_width_safe_integer_and_consistent_counts() {
    let output = snapshot("disk 9007199254740991 9007199254740990 1 100% /mnt");
    let rows = json!(Filesystem::parse_output(&output, 0).unwrap());
    assert_eq!(rows[0]["totalKib"], 9_007_199_254_740_991_u64);
    for values in [
        "9007199254740992 1 9 10%", "00000000000000010 1 9 10%", "0 0 0 0%", "10 0 0 0%",
        "10 11 0 100%", "10 0 11 0%", "10 6 6 50%", "10 -1 9 10%", "10 1 -9 10%",
    ] {
        reject_row(&format!("disk {values} /mnt"));
    }
}

#[test]
fn measures_each_name_in_utf8_bytes() {
    let source = "盘".repeat(1365) + "x";
    let mount = format!("/{}", "数".repeat(1365));
    assert_eq!((source.len(), mount.len()), (4096, 4096));
    let row = format!("{source} 10 1 9 10% {mount}");
    let rows = json!(Filesystem::parse_output(&snapshot(&row), 0).unwrap());
    assert_eq!(rows[0]["source"], source);
    assert_eq!(rows[0]["mountPoint"], mount);
    reject_row(&format!("x{row}"));
    reject_row(&format!("{row}x"));
}

fn pad_line(line: &str, bytes: usize) -> String {
    line.replacen(' ', &" ".repeat(bytes - line.len() + 1), 1)
}

#[test]
fn caps_both_header_and_data_lines_at_16_kib_excluding_lf() {
    let limit = 16 * 1024;
    let header = pad_line(HEADER.trim_end(), limit);
    let row = pad_line("盘 10 1 9 10% /数据", limit);
    let output = format!("{header}\n{row}\n{END}");
    assert_eq!(Filesystem::parse_output(&output, 0).unwrap().len(), 1);
    assert!(Filesystem::parse_output(&output.replacen(' ', "  ", 1), 0).is_err());
    reject_row(&pad_line(&row, limit + 1));
}

#[test]
fn counts_header_newlines_and_marker_in_the_512_kib_limit() {
    let limit = 512 * 1024;
    let mut output = HEADER.to_owned();
    for i in 0..31 {
        output.push_str(&pad_line(&format!("disk 10 1 9 10% /m{i}"), 16 * 1024));
        output.push('\n');
    }
    let remaining = limit - output.len() - END.len() - 1;
    output.push_str(&pad_line(ROOT, remaining));
    output.push('\n');
    output.push_str(END);
    assert_eq!(output.len(), limit);
    assert_eq!(Filesystem::parse_output(&output, 0).unwrap().len(), 32);
    // Only grow the short header so that each line is still individually valid.
    let error = Filesystem::parse_output(&output.replacen(' ', "  ", 1), 0).unwrap_err();
    assert!(error.contains("512 KiB"));
}

#[test]
fn enforces_the_row_limit_independently_of_total_bytes() {
    let rows: String = (0..2048).map(|i| format!("disk 10 1 9 10% /m{i}\n")).collect();
    let output = format!("{HEADER}{rows}{END}");
    assert_eq!(Filesystem::parse_output(&output, 0).unwrap().len(), 2048);
    let error = Filesystem::parse_output(&snapshot(&format!("{rows}{ROOT}")), 0).unwrap_err();
    assert!(error.contains("2048"));
}

#[test]
fn nonzero_exit_rejects_even_complete_data_and_never_echoes_diagnostics() {
    let output = snapshot(ROOT);
    for code in [1, 124, 126, 127, 255] {
        let error = Filesystem::parse_output(&output, code).unwrap_err();
        let noisy = format!("fixture diagnostic\n{output}");
        assert_eq!(Filesystem::parse_output(&noisy, code).unwrap_err(), error);
        assert!(!error.contains("overlay"));
    }
}

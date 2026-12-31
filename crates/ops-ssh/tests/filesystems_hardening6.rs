//! In-memory replies to the fixed df query. No command or SSH session.
use ops_ssh::Filesystem;
use serde_json::json;

const HEADER: &str = "Filesystem 1024-blocks Used Available Capacity Mounted on\n";
const END: &str = "HARBOR_DISKS_END\n";
const FIRST: &str = "disk 8 4 4 50% /数据\n";
const BAD_ROW: &str = "文件系统字段异常或超限，来源和挂载点不能含空白字符，未更新列表";
const DUPLICATE: &str = "文件系统列表包含重复挂载点，未更新列表";

fn snapshot(rows: &str) -> String {
    format!("{HEADER}{rows}\n{END}")
}

#[track_caller]
fn reject_row(row: &str) {
    let output = snapshot(&format!("{FIRST}{row}\ntmpfs 2 0 2 0% /run"));
    assert_eq!(Filesystem::parse_output(&output, 0).unwrap_err(), BAD_ROW);
}

#[test]
fn reserved_default_ignorables_cannot_supply_content_or_disguise_a_mount() {
    let reserved = ['\u{2065}', '\u{e0000}']
        .into_iter()
        .chain('\u{fff0}'..='\u{fff8}')
        .chain('\u{e0002}'..='\u{e001f}')
        .chain('\u{e0080}'..='\u{e00ff}')
        .chain('\u{e01f0}'..='\u{e0fff}');
    for c in reserved {
        reject_row(&format!("/dev/\u{2800}{c}\u{e0100}/卷 8 4 4 50% /备份"));
        reject_row(&format!("disk 8 4 4 50% /数{c}据"));
    }
}

#[test]
fn shorthand_controls_inside_visible_text_invalidate_either_name() {
    for c in '\u{1bca0}'..='\u{1bca3}' {
        reject_row(&format!("盘{c}符 8 4 4 50% /备份"));
        reject_row(&format!("disk 8 4 4 50% /文{c}件/备份"));
    }
}

#[test]
fn selector_boundaries_are_preserved_and_overlong_keys_are_never_clipped() {
    let literal = r"盘\u2065";
    let source = format!("{literal}{}\u{e0100}", "s".repeat(4092 - literal.len()));
    let prefix = format!("/{}", "p".repeat(4091));
    let first = format!("{prefix}\u{e0100}");
    let last = format!("{prefix}\u{e01ef}");
    assert_eq!((source.len(), first.len(), last.len()), (4096, 4096, 4096));
    let rows = format!("{source} 1 1 0 100% {first}\n{source} 1 1 0 100% {last}");
    let parsed = json!(Filesystem::parse_output(&snapshot(&rows), 0).unwrap());
    assert_eq!(parsed[0]["source"], source);
    assert_eq!(parsed[0]["mountPoint"], first);
    assert_eq!(parsed[1]["mountPoint"], last);

    let error = |row: &str| {
        Filesystem::parse_output(&snapshot(&format!("{rows}\n{row}")), 0)
            .err()
            .expect("unexpectedly accepted a third mount")
    };
    assert_eq!(error(&format!("other 1 0 1 0% {last}")), DUPLICATE);
    assert_eq!(error(&format!("other 1 0 1 0% {last}x")), BAD_ROW);
    assert_eq!(error(&format!("{source}x 1 0 1 0% {last}")), BAD_ROW);
    assert_eq!(error(&format!("other 1 0 1 0% {prefix}\u{e01f0}")), BAD_ROW);
}

#[test]
fn a_repeated_record_in_the_first_excess_slot_hits_the_row_limit() {
    let mut body = String::from(FIRST);
    for i in 1..2047 {
        body.push_str(&format!("disk 8 4 4 50% /数据/{i}\n"));
    }
    let repeat = |rows: &str| {
        Filesystem::parse_output(&format!("{HEADER}{rows}{FIRST}{END}"), 0).unwrap_err()
    };
    assert_eq!(repeat(&body), DUPLICATE);
    body.push_str("disk 8 4 4 50% /数据\u{e01ef}\n");
    assert_eq!(repeat(&body), "文件系统列表超过 2048 项限制");
}

#[test]
fn a_framed_empty_reply_still_checks_header_length_and_completion() {
    let limit = 16 * 1024;
    let header = HEADER.replacen(' ', &" ".repeat(limit + 2 - HEADER.len()), 1);
    assert_eq!(header.len(), limit + 1); // Includes LF.
    let error = |text: &str| Filesystem::parse_output(text, 0).unwrap_err();
    let empty = format!("{header}{END}");
    assert_eq!(error(&empty), "远端未返回文件系统记录，请检查 df 输出");
    assert!(error(&empty.replacen(' ', "  ", 1)).contains("格式异常"));
    assert_eq!(error(empty.trim_end()), error(""));
}

#[test]
fn truncated_or_control_spliced_end_lines_do_not_join_the_next_marker() {
    let data = format!("{HEADER}{FIRST}");
    let missing = Filesystem::parse_output(&data, 0).unwrap_err();
    for i in 1..END.len() {
        let (left, right) = END.split_at(i);
        let extra = format!("{data}{left}\n{END}");
        assert_eq!(Filesystem::parse_output(&extra, 0).unwrap_err(), BAD_ROW);
        for control in ['\0', '\r', '\u{2065}', '\u{1bca0}'] {
            let broken = format!("{data}{left}{control}{right}");
            assert_eq!(Filesystem::parse_output(&broken, 0).unwrap_err(), missing);
        }
    }
}

#[test]
fn truncated_diagnostics_obey_the_byte_limit_before_exit_status() {
    let limit = 512 * 1024;
    let mut output = format!("{HEADER}{FIRST}fixture: ");
    output.push_str(&"x".repeat(limit - output.len() - END.len() + 1));
    output.push_str(END.trim_end());
    assert_eq!(output.len(), limit);
    let timeout = Filesystem::parse_output("", 124).unwrap_err();
    assert_eq!(Filesystem::parse_output(&output, 124).unwrap_err(), timeout);
    output.push('\n');
    for code in [0, 124] {
        let error = Filesystem::parse_output(&output, code).unwrap_err();
        assert_eq!(error, "文件系统列表超过 512 KiB 限制");
    }
}

#[test]
fn counts_cross_u32_without_narrowing_or_accepting_negative_aliases() {
    let max = u32::MAX;
    let next = u64::from(max) + 1;
    let rows = format!("d {max} 1 {max} 1% /a\nd {next} {next} 0 100% /b\nd {next} 0 {next} 0% /c");
    let parsed = json!(Filesystem::parse_output(&snapshot(&rows), 0).unwrap());
    assert_eq!(parsed[0]["totalKib"], max);
    assert_eq!(parsed[0]["availableKib"], max);
    assert_eq!(parsed[1]["totalKib"], next);
    assert_eq!(parsed[1]["usedKib"], next);
    assert_eq!(parsed[2]["availableKib"], next);
    // Wrapping signed values into u32 or u8 would reproduce the valid first row.
    for fields in [
        format!("-1 1 {max} 1%"),
        format!("{max} -{max} {max} 1%"),
        format!("{max} 1 -1 1%"),
        format!("{max} 1 {max} -255%"),
        format!("{max} 1 {max} 257%"),
    ] {
        reject_row(&format!("d {fields} /a"));
    }
}

#[test]
fn reserved_capacity_does_not_relax_exact_percentage_cutoffs() {
    let total = (1_u64 << 53) - 1;
    // Leave reserved space and make the open ratio bounds exact at 70% and 90%.
    let blocks = 8_000_000_000_000_000_u64;
    for percent in [70, 90] {
        let used = blocks / 100 * percent;
        let free = blocks - used;
        let lower = format!("disk {total} {used} {}", free + 1);
        let upper = format!("disk {total} {} {free}", used + 1);
        let next = percent + 1;
        let rows = format!("{lower} {percent}% /a\n{upper} {next}% /b");
        let parsed = json!(Filesystem::parse_output(&snapshot(&rows), 0).unwrap());
        assert_eq!(parsed[0]["usePercent"], percent);
        assert_eq!(parsed[1]["usePercent"], next);
        reject_row(&format!("{lower} {next}% /a"));
        reject_row(&format!("{upper} {percent}% /b"));
    }
}

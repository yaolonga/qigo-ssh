//! In-memory df replies only. No local command or SSH connection.
use ops_ssh::Filesystem;
use serde_json::json;

const HEADER: &str = "Filesystem 1024-blocks Used Available Capacity Mounted on";
const END: &str = "HARBOR_DISKS_END\n";
const BAD_ROW: &str = "文件系统字段异常或超限，来源和挂载点不能含空白字符，未更新列表";

fn snapshot(rows: &str) -> String {
    format!("{HEADER}\n{rows}\n{END}")
}

#[track_caller]
fn reject_row(row: &str) {
    let output = snapshot(&format!("root 1 1 0 100% /\n{row}\ntmpfs 4 0 4 0% /run"));
    assert_eq!(Filesystem::parse_output(&output, 0).unwrap_err(), BAD_ROW);
}

fn fillers_and_selectors() -> impl Iterator<Item = char> {
    ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{2800}']
        .into_iter()
        .chain('\u{180b}'..='\u{180d}')
        .chain(['\u{180f}'])
        .chain('\u{fe00}'..='\u{fe0f}')
        .chain('\u{e0100}'..='\u{e01ef}')
}

#[test]
fn fillers_and_selectors_cannot_supply_a_source_or_device_name() {
    for c in fillers_and_selectors() {
        reject_row(&format!("{c} 1 1 0 100% /盘"));
        reject_row(&format!("/dev/{c} 1 1 0 100% /盘"));
    }
    let mixed: String = fillers_and_selectors().collect();
    reject_row(&format!("//host/{mixed}/volume 1 1 0 100% /盘"));
}

#[test]
fn slashes_and_neighboring_directories_cannot_hide_a_blank_component() {
    for c in fillers_and_selectors() {
        reject_row(&format!("disk 1 1 0 100% /{c}"));
        reject_row(&format!("disk 1 1 0 100% /数据/{c}/归档"));
    }
    let mixed: String = fillers_and_selectors().collect();
    reject_row(&format!("disk 1 1 0 100% /数据//{mixed}/"));
}

#[test]
fn mixed_names_preserve_every_scalar_and_only_exact_mounts_collide() {
    let marks: String = fillers_and_selectors().collect();
    assert_eq!(marks.chars().count(), 265);
    let source = format!("//host/{marks}卷");
    let path = format!("/数据/盘{marks}/");
    let rows = format!("{source} 1 1 0 100% /数据/盘/\n{source} 1 1 0 100% {path}");
    let parsed = json!(Filesystem::parse_output(&snapshot(&rows), 0).unwrap());
    assert_eq!(parsed[1]["source"], source);
    assert_eq!(parsed[1]["mountPoint"], path);
    let duplicate = snapshot(&format!("{rows}\nother 4 0 4 0% {path}"));
    assert_eq!(
        Filesystem::parse_output(&duplicate, 0).unwrap_err(),
        "文件系统列表包含重复挂载点，未更新列表"
    );
}

#[test]
fn checking_for_content_must_not_skip_controls_after_visible_text() {
    for c in ('\0'..='\x1f')
        .chain('\x7f'..='\u{9f}')
        .chain(['\u{061c}', '\u{200e}', '\u{200f}'])
        .chain('\u{202a}'..='\u{202e}')
        .chain('\u{2066}'..='\u{2069}')
    {
        reject_row(&format!("卷\u{fe0f}{c}名 1 1 0 100% /盘"));
        reject_row(&format!("disk 1 1 0 100% /数据/盘\u{2800}{c}名"));
    }
}

#[test]
fn an_empty_reply_keeps_the_same_exit_diagnostic_as_a_framed_empty_list() {
    let empty = format!("{HEADER}\n{END}");
    for (code, reason) in [(126, "权限"), (127, "找不到 df"), (255, "断开")] {
        let error = Filesystem::parse_output("", code).unwrap_err();
        assert!(error.contains(reason));
        assert_eq!(Filesystem::parse_output(&empty, code).unwrap_err(), error);
    }
    // Joining a second snapshot must not supply missing records or hide an empty list.
    let full = snapshot("disk 4 0 4 0% /盘");
    for joined in [format!("{empty}{full}"), format!("{full}{empty}")] {
        assert!(Filesystem::parse_output(&joined, 0).is_err());
    }
}

#[test]
fn a_marker_shaped_mount_suffix_cannot_replace_a_damaged_end_line() {
    let full = snapshot("root 1 1 0 100% /\ndisk 4 0 4 0% /HARBOR_DISKS_END");
    let data = full.strip_suffix(END).unwrap();
    assert!(Filesystem::parse_output(data, 0).is_err());
    for i in 0..END.len() - 1 {
        let mut marker = END.to_owned();
        marker.remove(i);
        assert!(Filesystem::parse_output(&format!("{data}{marker}"), 0).is_err());
    }
    // Lose just the LF between rows while keeping the real end line intact.
    assert!(Filesystem::parse_output(&full.replace("/\ndisk", "/disk"), 0).is_err());
}

fn pad(line: &str, size: usize) -> String {
    line.replacen(' ', &" ".repeat(size - line.len() + 1), 1)
}

#[test]
fn all_byte_and_row_limits_hold_in_one_snapshot() {
    const LIMIT: usize = 512 * 1024;
    const LINE: usize = 16 * 1024;
    let source = format!("d{}", "\u{2800}".repeat(1365));
    let mount = format!("/盘{}", "\u{e0100}".repeat(1023));
    assert_eq!((source.len(), mount.len()), (4096, 4096));
    let header = pad(HEADER, LINE);
    let row = |src: &str, path: &str| pad(&format!("{src} 1 1 0 100% {path}"), LINE);
    let last = row(&source, &mount);
    let mut body = String::new();
    for i in 1..=2046 {
        body.push_str(&pad(&format!("d 1 1 0 100% /m{i}"), 239));
        body.push('\n');
    }
    // A short root row absorbs any change in framing, row length or count.
    let build = |head: &str, tail: &str, extra: &str| {
        let remaining = LIMIT - head.len() - body.len() - extra.len() - tail.len() - END.len() - 3;
        let root = pad("d 1 1 0 100% /", remaining);
        let output = format!("{head}\n{root}\n{body}{extra}{tail}\n{END}");
        assert_eq!(output.len(), LIMIT);
        output
    };
    let full = build(&header, &last, "");
    let parsed = Filesystem::parse_output(&full, 0).unwrap();
    assert_eq!(parsed.len(), 2048);
    let final_row = json!(parsed.last().unwrap());
    assert_eq!(final_row["source"], source);
    assert_eq!(final_row["mountPoint"], mount);

    let error = |output: String| Filesystem::parse_output(&output, 0).unwrap_err();
    assert!(error(build(&pad(HEADER, LINE + 1), &last, "")).contains("格式异常"));
    assert_eq!(error(build(&header, &pad(&last, LINE + 1), "")), BAD_ROW);
    assert_eq!(error(build(&header, &row(&format!("{source}x"), &mount), "")), BAD_ROW);
    assert_eq!(error(build(&header, &row(&source, &format!("{mount}x")), "")), BAD_ROW);
    assert!(error(build(&header, &last, "d 1 1 0 100% /extra\n")).contains("2048"));
    assert!(error(full.replacen("\nd ", "\nd  ", 1)).contains("512 KiB"));
}

#[test]
fn full_and_empty_disks_must_not_result_from_clamping_invalid_numbers() {
    let max = (1_u64 << 53) - 1;
    let over = max + 1;
    let full = format!("d {max} {max} 0 100% /full");
    let empty = format!("d {max} 0 {max} 0% /empty");
    let output = snapshot(&format!("{full}\n{empty}"));
    assert_eq!(Filesystem::parse_output(&output, 0).unwrap().len(), 2);
    // Clamping just the offending column would produce one of the valid rows above.
    for row in [
        format!("d {over} {max} 0 100% /full"),
        format!("d {max} {over} 0 100% /full"),
        format!("d {max} 0 {over} 0% /empty"),
        format!("d {max} -1 {max} 0% /empty"),
        format!("d {max} {max} -1 100% /full"),
        format!("d {max} 0 {max} -1% /empty"),
        format!("d {max} {max} 0 101% /full"),
    ] {
        reject_row(&row);
    }
}

#[test]
fn one_unit_in_a_cross_product_distinguishes_adjacent_percentages() {
    let max = (1_u64 << 53) - 1;
    let low = 11 * max / 100;
    let high = max - low;
    // Both strict comparisons are just one unit from equality, below f64 precision.
    assert_eq!(11 * max - 100 * low, 1);
    assert_eq!(100 * high - 89 * max, 1);
    let a = format!("d {max} {} {high}", low + 1);
    let b = format!("d {max} {high} {}", low + 1);
    let output = snapshot(&format!("{a} 11% /a\n{a} 12% /b\n{b} 89% /c\n{b} 90% /d"));
    let rows = json!(Filesystem::parse_output(&output, 0).unwrap());
    for (i, percent) in [11, 12, 89, 90].into_iter().enumerate() {
        assert_eq!(rows[i]["usePercent"], percent);
    }
    // Transfer one KiB, keeping both the sum and the total fixed.
    reject_row(&format!("d {max} {} {} 11% /a", low + 2, high - 1));
    reject_row(&format!("d {max} {} {} 90% /d", high - 1, low + 2));
}

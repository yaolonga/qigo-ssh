//! Synthetic df snapshots only. No command or SSH session.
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
fn middle_error(row: &str) -> String {
    let output = snapshot(&format!("{FIRST}{row}\ntmpfs 1 0 1 0% /run"));
    Filesystem::parse_output(&output, 0).err().expect("accepted invalid middle row")
}

fn noncharacters() -> impl Iterator<Item = char> {
    ('\u{fdd0}'..='\u{fdef}').chain((0..=16).flat_map(|plane| {
        [0xfffe, 0xffff].map(|offset| char::from_u32(plane * 0x10000 + offset).unwrap())
    }))
}

#[test]
fn noncharacters_in_a_source_invalidate_the_whole_snapshot() {
    assert_eq!(noncharacters().count(), 66);
    for c in noncharacters() {
        let row = format!("/dev/卷{c}名 8 4 4 50% /备份");
        assert_eq!(middle_error(&row), BAD_ROW, "U+{:04X}", c as u32);
    }
}

#[test]
fn noncharacters_in_a_mount_are_neither_kept_nor_stripped_before_deduplication() {
    for c in noncharacters() {
        let row = format!("disk 8 4 4 50% /数{c}据");
        assert_eq!(middle_error(&row), BAD_ROW, "U+{:04X}", c as u32);
    }
}

#[test]
fn adjacent_scalars_and_literal_escapes_survive_as_distinct_keys() {
    let source = "卷\u{fdcf}\u{fdf0}\u{1fdd0}";
    let mut rows = String::new();
    let mut paths = Vec::new();
    for plane in 0..=16 {
        let c = char::from_u32(plane * 0x10000 + 0xfffd).unwrap();
        let path = format!(r"/数据/\uFDD0/\U0010FFFF/{c}");
        rows.push_str(&format!("{source} 8 4 4 50% {path}\n"));
        paths.push(path);
    }
    let output = format!("{HEADER}{rows}{END}");
    let parsed = Filesystem::parse_output(&output, 0).unwrap();
    assert_eq!(parsed.len(), paths.len());
    for (row, path) in parsed.iter().zip(&paths) {
        assert_eq!(json!(row)["source"], source);
        assert_eq!(json!(row)["mountPoint"], path.as_str());
    }
    let repeated = snapshot(&format!("{rows}other 8 0 8 0% {}", paths[16]));
    assert_eq!(Filesystem::parse_output(&repeated, 0).unwrap_err(), DUPLICATE);
}

#[test]
fn a_plane_boundary_at_the_last_byte_of_either_name_is_checked_in_full() {
    let source = "s".repeat(4093);
    let path = format!("/{}", "p".repeat(4092));
    let row = |s: char, p: char| {
        let line = format!("{source}{s} 8 4 4 50% {path}{p}");
        line.replacen(' ', &" ".repeat(16385 - line.len()), 1)
    };
    let valid = row('\u{fffd}', '\u{fffd}');
    assert_eq!(valid.len(), 16 * 1024);
    let parsed = json!(Filesystem::parse_output(&snapshot(&valid), 0).unwrap());
    assert_eq!(parsed[0]["source"], format!("{source}\u{fffd}"));
    assert_eq!(parsed[0]["mountPoint"], format!("{path}\u{fffd}"));
    // Same byte width but forbidden, or permitted and one byte too long.
    for c in ['\u{fffe}', '\u{ffff}', '\u{10fffd}'] {
        assert_eq!(middle_error(&row(c, '\u{fffd}')), BAD_ROW);
        assert_eq!(middle_error(&row('\u{fffd}', c)), BAD_ROW);
    }
    assert_eq!(middle_error(&valid.replacen(' ', "  ", 1)), BAD_ROW);
}

#[test]
fn empty_outputs_do_not_narrow_exit_codes_to_eight_bits() {
    let empty = format!("{HEADER}{END}");
    let generic = Filesystem::parse_output("", 1).unwrap_err();
    for code in [0, 124, 126, 127, 255] {
        for output in ["", empty.as_str()] {
            assert_ne!(Filesystem::parse_output(output, code).unwrap_err(), generic);
            for alias in [code - 256, code + 256] {
                assert_eq!(Filesystem::parse_output(output, alias).unwrap_err(), generic);
            }
        }
    }
}

#[test]
fn every_nonempty_prefix_of_a_second_reply_invalidates_the_first() {
    let first = format!("{HEADER}{FIRST}{END}");
    let second = snapshot("卷📦 8 4 4 50% /备份\u{10fffd}");
    let missing = Filesystem::parse_output("", 0).unwrap_err();
    for (cut, _) in second.char_indices().skip(1) {
        let output = format!("{first}{}", &second[..cut]);
        assert_eq!(Filesystem::parse_output(&output, 0).unwrap_err(), missing, "cut {cut}");
    }
    let joined = format!("{first}{second}");
    assert_eq!(Filesystem::parse_output(&joined, 0).unwrap_err(), BAD_ROW);
}

#[test]
fn invalid_numbers_are_checked_before_a_repeated_mount() {
    let valid = ["9007199254740991", "4503599627370496", "4503599627370496", "050"];
    let row = |fields: [&str; 4]| format!("other {}% /数据", fields.join(" "));
    assert_eq!(middle_error(&row(valid)), DUPLICATE);
    for (i, field) in valid.iter().enumerate() {
        // Keep the same width when corrupting a digit, or overflow by one.
        let overflow = if i == 3 { "101" } else { "9007199254740992" };
        for bad in [format!("-{}", &field[1..]), format!("{}\0{}", &field[..1], &field[2..]), overflow.to_owned()] {
            let mut fields = valid;
            fields[i] = &bad;
            assert_eq!(middle_error(&row(fields)), BAD_ROW, "column {i}");
        }
    }
}

#[test]
fn both_open_rounding_endpoints_hold_for_every_positive_percent() {
    // With U + A = 101, the possible percentage lies strictly between U-1 and U.
    for used in 1..=100 {
        let row = |percent| format!("disk 100 {used} {} {percent}% /盘", 101 - used);
        let parsed = json!(Filesystem::parse_output(&snapshot(&row(used)), 0).unwrap());
        assert_eq!(parsed[0]["usePercent"], used);
        assert_eq!(middle_error(&row(used - 1)), BAD_ROW);
        assert_eq!(middle_error(&row(used + 1)), BAD_ROW);
    }
}

#[test]
fn row_and_byte_limits_still_apply_to_a_malformed_duplicate() {
    const LIMIT: usize = 512 * 1024;
    let mut prefix = format!("{HEADER}{FIRST}");
    let spaces = " ".repeat(232);
    for i in 1..2047 {
        prefix.push_str(&format!("disk{spaces}8 4 4 50% /{i:04}\n"));
    }
    let finish = |extra: &str| {
        let source = "卷\u{10ffff}";
        let tail = "8 4 4 50% /数据\n";
        let padding = LIMIT - prefix.len() - extra.len() - source.len() - tail.len() - END.len();
        let output = format!("{prefix}{extra}{source}{}{tail}{END}", " ".repeat(padding));
        assert_eq!(output.len(), LIMIT);
        output
    };
    let last = finish("");
    let valid = last.replace('\u{10ffff}', "\u{10fffd}");
    assert_eq!(Filesystem::parse_output(&valid, 0).unwrap_err(), DUPLICATE);
    assert_eq!(Filesystem::parse_output(&last, 0).unwrap_err(), BAD_ROW);
    let excess = finish("disk 1 1 0 100% /extra\n");
    assert_eq!(Filesystem::parse_output(&excess, 0).unwrap_err(), "文件系统列表超过 2048 项限制");
    let longer = format!("{excess}\0");
    assert_eq!(Filesystem::parse_output(&longer, 0).unwrap_err(), "文件系统列表超过 512 KiB 限制");
}

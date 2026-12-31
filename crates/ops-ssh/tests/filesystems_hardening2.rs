//! Synthetic replies to the fixed six-column df query. No local mounts or SSH.
use ops_ssh::Filesystem;
use serde_json::{json, Value};

const HEADER: &str = "Filesystem 1024-blocks Used Available Capacity Mounted on\n";
const END: &str = "HARBOR_DISKS_END\n";
const FIRST: &str = "disk 1024 512 512 50% /数据/归档";

fn reply(rows: &str) -> String {
    format!("{HEADER}{rows}\n{END}")
}

#[track_caller]
fn parsed(rows: &str) -> Value {
    json!(Filesystem::parse_output(&reply(rows), 0).unwrap())
}

#[track_caller]
fn reject_last(row: &str) {
    let output = reply(&format!("{FIRST}\n{row}"));
    assert!(Filesystem::parse_output(&output, 0).is_err(), "{row:?}");
}

#[test]
fn literal_space_spellings_are_distinct_from_unicode_whitespace() {
    // df -P has no escape convention. Never decode a literal backslash or %20.
    let paths = [r"/卷/甲\040乙", "/卷/甲%20乙", "/卷/甲␠乙", "/卷/甲🚀乙"];
    let rows = paths.map(|path| format!("disk 1 0 1 0% {path}")).join("\n");
    let result = parsed(&rows);
    for (i, path) in paths.iter().enumerate() {
        assert_eq!(result[i]["mountPoint"], *path);
    }
    for space in ["\\ ", "\u{1680}", "\u{2007}", "\u{2009}", "\u{202f}", "\u{205f}"] {
        reject_last(&format!("disk 1 0 1 0% /卷/甲{space}乙"));
    }
}

#[test]
fn invisible_formats_cannot_disguise_a_second_mount_or_source() {
    for ch in ['\u{00ad}', '\u{180e}'].into_iter()
        .chain('\u{2061}'..='\u{2064}')
        .chain('\u{206a}'..='\u{206f}')
        .chain('\u{fff9}'..='\u{fffb}')
    {
        reject_last(&format!("disk 1 0 1 0% /数据/归{ch}档"));
        reject_last(&format!("di{ch}sk 1 0 1 0% /备份"));
    }
}

#[test]
fn kib_counts_stay_exact_on_both_sides_of_mib_through_eib() {
    for unit in 1..=5 {
        let boundary = 1024_u64.pow(unit);
        for kib in [boundary - 1, boundary, boundary + 1] {
            let rows = parsed(&format!(
                "full {kib} {kib} 0 100% /满\nempty {kib} 0 {kib} 0% /空"
            ));
            assert_eq!(rows[0]["totalKib"], kib);
            assert_eq!(rows[0]["usedKib"], kib);
            assert_eq!(rows[1]["availableKib"], kib);
        }
    }
}

#[test]
fn sub_kib_rounding_can_give_identical_counts_with_different_percentages() {
    // Of 1024 bytes, using 1, 512 or 1023 bytes rounds both counters to 1 KiB.
    for percent in [1, 50, 100] {
        let rows = parsed(&format!("tiny 1 1 1 {percent}% /tiny"));
        assert_eq!(rows[0]["usePercent"], percent);
    }
    reject_last("tiny 1 1 1 0% /tiny");
    reject_last("tiny 1 1 1 101% /tiny");
}

#[test]
fn one_kib_straddles_the_99_percent_cutoff_near_the_safe_integer_limit() {
    // U + A - 1 is divisible by 100. Moving one rounded KiB from available
    // to used moves the open lower bound exactly onto the old upper bound.
    let denominator = 9_007_199_254_740_900_u64;
    let available = denominator / 100;
    let used = denominator - available;
    let below = format!("large {denominator} {used} {}", available + 1);
    let above = format!("large {denominator} {} {available}", used + 1);
    let rows = parsed(&format!("{below} 99% /a\n{above} 100% /b"));
    assert_eq!(rows[0]["usePercent"], 99);
    assert_eq!(rows[1]["usePercent"], 100);
    reject_last(&format!("{below} 100% /a"));
    reject_last(&format!("{above} 99% /b"));
}

#[test]
fn overfull_rows_never_clamp_or_wrap_to_valid_percentages() {
    for row in [
        "disk 100 100 -1 101% /full",
        "disk 100 100 0 101% /full",
        "disk 100 0 100 256% /empty",
        "disk 100 100 0 356% /full",
    ] {
        reject_last(row);
    }
}

#[test]
fn read_only_image_and_full_disk_share_the_same_six_columns() {
    let rows = parsed(
        "/dev/loop7 4096 4096 0 100% /media/镜像(ro)\n\
         /dev/demo 4096 4096 0 100% /data",
    );
    assert_eq!(rows, json!([
        {"source":"/dev/loop7","mountPoint":"/media/镜像(ro)","totalKib":4096,
         "usedKib":4096,"availableKib":0,"usePercent":100},
        {"source":"/dev/demo","mountPoint":"/data","totalKib":4096,
         "usedKib":4096,"availableKib":0,"usePercent":100}
    ]));
    // A seventh field is not a mount option in the fixed protocol.
    reject_last("/dev/loop7 4096 4096 0 100% /media/镜像 (ro)");
}

#[test]
fn pseudo_sources_do_not_override_the_path_used_for_mount_grouping() {
    let mounts = [
        ("tmpfs", "/dev/shm"),
        ("tmpfs", "/var/tmp"),
        ("devtmpfs", "/dev"),
        ("proc", "/proc"),
        ("sysfs", "/sys"),
        ("/dev/demo", "/run/data"),
    ];
    let rows = mounts.map(|(src, path)| format!("{src} 8 1 7 13% {path}")).join("\n");
    let result = parsed(&rows);
    assert_eq!(result.as_array().unwrap().len(), mounts.len());
    for (i, (source, path)) in mounts.into_iter().enumerate() {
        assert_eq!(result[i]["source"], source);
        assert_eq!(result[i]["mountPoint"], path);
    }
    // A pseudo source is not a reason to silently discard a malformed record.
    reject_last("proc 0 0 0 - /proc");
    reject_last("sysfs - - - - /sys");
}

#[test]
fn every_utf8_prefix_from_empty_to_missing_final_lf_fails() {
    let output = reply(&format!("{FIRST}\ntmpfs 8 1 7 13% /run/缓存📦"));
    assert_eq!(Filesystem::parse_output(&output, 0).unwrap().len(), 2);
    for (cut, _) in output.char_indices() {
        assert!(Filesystem::parse_output(&output[..cut], 0).is_err(), "cut {cut}");
    }
}

#[test]
fn intact_marker_cannot_rescue_a_row_cut_before_the_absolute_path() {
    let fields = "卷📦 1024 513 511 51% ";
    for (cut, _) in fields.char_indices() {
        reject_last(&fields[..cut]);
    }
    reject_last(fields);
}

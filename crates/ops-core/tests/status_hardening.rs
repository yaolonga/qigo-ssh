use ops_core::status::{parse, Status};

const SAMPLE: &str = "cpu 100 0 20 80 10 0 0 0 12 1
total 1024
available 256
disk 4096 1200
load 1.23 0.50 0.04
up 93212.87
cpu 125 0 30 140 15 0 0 0 22 2
";

const EXPECTED: Status = Status {
    cpu: 35.0,
    memory_used: 768 * 1024,
    memory_total: 1024 * 1024,
    disk_used: 1200 * 1024,
    disk_total: 4096 * 1024,
    load: [1.23, 0.50, 0.04],
    uptime: 93212,
};

fn reject(input: &str) {
    assert!(parse(input).is_err(), "malformed status was accepted: {input:?}");
}

fn replace_once(input: &str, from: &str, to: &str) -> String {
    let changed = input.replacen(from, to, 1);
    assert_ne!(changed, input, "fixture token was not found: {from:?}");
    changed
}

fn with_each_line<F>(mut change: F) -> String
where
    F: FnMut(usize, &str) -> String,
{
    let rows: Vec<_> = SAMPLE
        .lines()
        .enumerate()
        .map(|(index, line)| change(index, line))
        .collect();
    rows.join("\n") + "\n"
}

#[test]
fn the_documented_snapshot_shape_and_extra_ascii_spaces_are_preserved() {
    let padded = with_each_line(|_, line| {
        let fields: Vec<_> = line.split_ascii_whitespace().collect();
        format!("  {}  ", fields.join("    "))
    });
    assert_eq!(parse(SAMPLE).unwrap(), EXPECTED);
    assert_eq!(parse(&padded).unwrap(), EXPECTED);
}

#[test]
fn every_required_field_is_missing_or_present_once() {
    for (index, _) in SAMPLE.lines().enumerate() {
        let missing = with_each_line(|current, line| {
            if current == index { String::new() } else { line.to_owned() }
        });
        reject(&missing);
    }

    for line in SAMPLE.lines() {
        reject(&replace_once(SAMPLE, line, &format!("{line}\n{line}")));
    }
}

#[test]
fn non_finite_negative_and_oversized_numbers_never_become_status_values() {
    for value in ["NaN", "inf", "-inf", "-1", "-0", "+1", "1e3"] {
        reject(&replace_once(SAMPLE, "1.23", value));
        reject(&replace_once(SAMPLE, "93212.87", value));
    }

    for (from, to) in [
        ("total 1024", "total -1"),
        ("available 256", "available -1"),
        ("disk 4096 1200", "disk 4096 -1"),
        ("cpu 125", "cpu 18446744073709551616"),
        ("load 1.23", "load 1000000.01"),
        ("up 93212.87", "up 18446744073709551616"),
    ] {
        reject(&replace_once(SAMPLE, from, to));
    }

    reject(&replace_once(SAMPLE, "total 1024", "total 18446744073709551615"));
    reject(&replace_once(SAMPLE, "available 256", "available 1025"));
    reject(&replace_once(SAMPLE, "disk 4096 1200", "disk 4096 4097"));
}

#[test]
fn fixed_english_labels_reject_localized_and_unknown_status_rows() {
    for (english, localized) in [
        ("cpu", "处理器"),
        ("total", "总计"),
        ("available", "可用"),
        ("disk", "磁盘"),
        ("load", "负载"),
        ("up", "运行时间"),
    ] {
        reject(&replace_once(SAMPLE, english, localized));
    }

    for row in ["state running", "status unknown", "health 1", "cpu0 1 2 3 4"] {
        reject(&replace_once(SAMPLE, "up 93212.87", row));
    }
    reject(&replace_once(SAMPLE, "available 256", "available ２５６"));
}

#[test]
fn truncated_output_and_truncated_rows_fail_without_partial_status() {
    for end in 0..SAMPLE.len() {
        reject(&SAMPLE[..end]);
    }
    reject(&SAMPLE[..SAMPLE.len() - 1]);
    reject(&replace_once(SAMPLE, "disk 4096 1200", "disk 4096"));
    reject(&replace_once(SAMPLE, "load 1.23 0.50 0.04", "load 1.23 0.50"));
}


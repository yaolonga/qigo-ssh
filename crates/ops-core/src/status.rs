use crate::Result;

// The two /proc/stat readings are separated by one second. Ignore guest fields
// (already counted in user/nice). df -P keeps each filesystem on a single line.
pub const COLLECT: &str = r#"export LC_ALL=C
set -e
head -n 1 /proc/stat
awk '/^MemTotal:/{print "total", $2} /^MemAvailable:/{print "available", $2}' /proc/meminfo
df -Pk / | awk 'NR==2 {print "disk", $2, $3}'
awk '{print "load", $1, $2, $3}' /proc/loadavg
awk '{print "up", $1}' /proc/uptime
sleep 1
head -n 1 /proc/stat"#;

#[derive(Debug, PartialEq)]
pub struct Status {
    pub cpu: f64,
    pub memory_used: u64,
    pub memory_total: u64,
    pub disk_used: u64,
    pub disk_total: u64,
    pub load: [f64; 3],
    pub uptime: u64,
}

const INVALID: &str = "无法解析主机状态。需要 Linux /proc、awk 和 df -Pk";
const ROWS: usize = 7;
// Even a cpu row with ten 20-digit counters fits with room for padding.
const MAX_LINE: usize = 256;
const MAX_LOAD: f64 = 1_000_000.0;

fn integer(s: &str) -> Result<u64> {
    if s.is_empty() || s.len() > 20 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return Err(INVALID.into());
    }
    s.parse().map_err(|_| INVALID.into())
}

// /proc/loadavg and /proc/uptime use hundredths. Validate the entire
// decimal, keeping whole seconds exact even beyond f64's integer precision.
fn decimal_whole(s: &str) -> Result<u64> {
    let Some((whole, fraction)) = s.split_once('.') else { return integer(s) };
    if !(1..=2).contains(&fraction.len()) || !fraction.bytes().all(|b| b.is_ascii_digit()) {
        return Err(INVALID.into());
    }
    integer(whole)
}

fn load_average(s: &str) -> Result<f64> {
    decimal_whole(s)?;
    s.parse::<f64>().ok().filter(|&n| n <= MAX_LOAD).ok_or_else(|| INVALID.into())
}

fn bytes(s: &str) -> Result<u64> {
    integer(s)?.checked_mul(1024).ok_or_else(|| INVALID.into())
}

struct Ticks {
    total: u64,
    idle: u64,
    columns: usize,
}

fn ticks(cols: &[&str]) -> Result<Ticks> {
    if !(4..=10).contains(&cols.len()) { return Err(INVALID.into()); }
    let mut total = 0u64;
    let mut idle = 0u64;
    for (i, col) in cols.iter().enumerate() {
        let n = integer(col)?;
        if i >= 8 { continue; } // Validate guest and guest_nice but exclude them from both sums.
        if i == 3 || i == 4 { idle = idle.checked_add(n).ok_or(INVALID)?; }
        total = total.checked_add(n).ok_or(INVALID)?;
    }
    Ok(Ticks { total, idle, columns: cols.len() })
}

fn cpu_percent(samples: &[Ticks]) -> Result<f64> {
    let [before, after] = samples else { return Err(INVALID.into()) };
    if before.columns != after.columns { return Err(INVALID.into()); }
    let elapsed = after.total.checked_sub(before.total).filter(|&n| n != 0).ok_or(INVALID)?;
    let idle = after.idle.checked_sub(before.idle).filter(|&n| n <= elapsed).ok_or(INVALID)?;
    // Multiply first to preserve exact integer alert thresholds (e.g. 7/100).
    // After the delta checks, only floating-point rounding can exceed 100%.
    let percent = 100.0 * (elapsed - idle) as f64 / elapsed as f64;
    Ok(percent.min(100.0))
}

/// Parse one complete COLLECT response. The two cpu rows are chronological
/// in arrival order (before and after sleep), never sorted or interchanged.
/// SSH merges stderr, so even a warning or a blank row invalidates the batch.
pub fn parse(text: &str) -> Result<Status> {
    // Two cpu readings and five singletons, each terminated by LF.
    if text.len() > ROWS * (MAX_LINE + 1) { return Err(INVALID.into()); }
    let data = text.strip_suffix('\n').ok_or(INVALID)?;
    // Check the batch shape before interpreting any row. This keeps a partial
    // or overlong response from being mistaken for a complete snapshot when a
    // future row kind is added below.
    let lines: Vec<_> = data.split('\n').collect();
    if lines.len() != ROWS { return Err(INVALID.into()); }
    let (mut total, mut available, mut disk, mut load, mut up) = (None, None, None, None, None);
    let mut samples = Vec::with_capacity(2);
    for line in lines {
        // Check before splitting so CR, tabs and other controls cannot become padding.
        if line.len() > MAX_LINE || !line.bytes().all(|b| matches!(b, b' '..=b'~')) {
            return Err(INVALID.into());
        }
        let cols: Vec<_> = line.split_ascii_whitespace().collect();
        match cols.as_slice() {
            ["cpu", times @ ..] if samples.len() < 2 => samples.push(ticks(times)?),
            ["total", v] if total.is_none() => total = Some(bytes(v)?),
            ["available", v] if available.is_none() => available = Some(bytes(v)?),
            ["disk", t, u] if disk.is_none() => disk = Some((bytes(t)?, bytes(u)?)),
            ["load", a, b, c] if load.is_none() => {
                load = Some([load_average(a)?, load_average(b)?, load_average(c)?]);
            }
            ["up", v] if up.is_none() => up = Some(decimal_whole(v)?),
            _ => return Err(INVALID.into()),
        }
    }
    let memory_total = total.filter(|&t| t > 0).ok_or(INVALID)?;
    let memory_used = memory_total.checked_sub(available.ok_or(INVALID)?).ok_or(INVALID)?;
    let (disk_total, disk_used) = disk.filter(|(t, u)| *t > 0 && u <= t).ok_or(INVALID)?;
    Ok(Status {
        cpu: cpu_percent(&samples)?,
        memory_total, memory_used, disk_total, disk_used,
        load: load.ok_or(INVALID)?,
        uptime: up.ok_or(INVALID)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const DATA: &str = "cpu 100 0 20 80 10 0 0 0 12 1
total 1024
available 256
disk 4096 1200
load 1.23 0.50 0.04
up 93212.87
cpu 125 0 30 140 15 0 0 0 22 2
";

    fn reject(text: &str) {
        assert_eq!(parse(text), Err(INVALID.into()), "{text:?}");
    }

    fn with_cpu(first: &str, second: &str) -> String {
        let (_, rest) = DATA.split_once('\n').unwrap();
        let (fields, _) = rest.rsplit_once("cpu ").unwrap();
        format!("cpu {first}\n{fields}cpu {second}\n")
    }

    #[test]
    fn linux_snapshot() {
        let s = parse(DATA).unwrap();
        assert_eq!(s.cpu, 35.0);
        assert_eq!(s.memory_total, 1024 * 1024);
        assert_eq!(s.memory_used, 768 * 1024);
        assert_eq!(s.disk_total, 4096 * 1024);
        assert_eq!(s.disk_used, 1200 * 1024);
        assert_eq!(s.load, [1.23, 0.50, 0.04]);
        assert_eq!(s.uptime, 93212);
    }

    #[test]
    fn every_field_is_required_and_singletons_cannot_repeat() {
        for line in DATA.lines() {
            let row = format!("{line}\n");
            reject(&DATA.replace(&row, ""));
            reject(&DATA.replace(&row, &row.repeat(2)));
        }
        // A different, otherwise valid second value cannot override the first.
        for row in ["total 2048", "available 0", "disk 10 1", "load 0 0 0", "up 7"] {
            reject(&DATA.replace("cpu 125", &format!("{row}\ncpu 125")));
        }
    }

    #[test]
    fn bad_column_counts_cannot_hide_among_valid_rows() {
        for row in [
            "total", "total 1 2", "available", "available 1 2", "disk 1", "disk 1 2 3",
            "load 1 2", "load 1 2 3 4", "up", "up 1 2",
        ] {
            reject(&DATA.replace("disk 4096", &format!("{row}\ndisk 4096")));
        }
        reject(&with_cpu("0 0 0", "1 0 0"));
        reject(&with_cpu("0 0 0 0 0 0 0 0 0 0 0", "1 0 0 0 0 0 0 0 0 0 0"));
        reject(&with_cpu("0 0 0 0 0 0 0 0 0", "1 0 0 0 0 0 0 0 bad"));
        reject(&with_cpu("1 0 0 0", "2 0 0 0 0"));
    }

    #[test]
    fn empty_lines_unknown_fields_and_warnings_fail_the_whole_sample() {
        for row in ["", "   ", "other 42", "cpu0 0 0 0 0", "awk: warning: example"] {
            reject(&format!("{row}\n{DATA}"));
            reject(&DATA.replace("load ", &format!("{row}\nload ")));
            reject(&format!("{DATA}{row}\n"));
        }
    }

    #[test]
    fn only_printable_ascii_and_lf_are_accepted() {
        for bad in [
            "\t", "\r", "\x0b", "\x0c", "\0", "\x1b", "\x7f", "\u{a0}", "\u{202e}", "字", "\u{fffd}",
        ] {
            reject(&DATA.replace("total ", &format!("total{bad}")));
            reject(&DATA.replace("22 2", &format!("22 2{bad}")));
        }
        reject(&DATA.replace('\n', "\r\n"));
        reject(&DATA.replace("256", "２５６"));
    }

    #[test]
    fn line_limit_includes_space_padding_but_excludes_lf() {
        let padded = |len: usize| {
            let spaces = " ".repeat(len - "total1024".len());
            DATA.replace("total 1024", &format!("total{spaces}1024"))
        };
        assert_eq!(parse(&padded(256)).unwrap(), parse(DATA).unwrap());
        reject(&padded(257));
        reject(&padded(64 * 1024));
    }

    #[test]
    fn every_truncated_prefix_is_rejected_without_panicking() {
        for end in 0..DATA.len() {
            reject(&DATA[..end]);
        }
    }

    #[test]
    fn loads_are_bounded_individually() {
        let at_limit = DATA.replace("1.23 0.50 0.04", "0 999999.99 1000000.00");
        assert_eq!(parse(&at_limit).unwrap().load, [0.0, 999_999.99, 1_000_000.0]);
        for value in ["1.23", "0.50", "0.04"] {
            reject(&DATA.replace(value, "1000000.01"));
            reject(&DATA.replace(value, "1000001"));
        }
    }

    #[test]
    fn load_and_uptime_require_unsigned_decimals_with_at_most_two_places() {
        for bad in ["NaN", "inf", "-1", "-0", "+1", "1e1", ".5", "1.", "1.234", "1.2.3", "0.0x"] {
            reject(&DATA.replace("1.23", bad));
            reject(&DATA.replace("93212.87", bad));
        }
        let short = DATA.replace("1.23", "1.2").replace("93212.87", "0.9");
        let s = parse(&short).unwrap();
        assert_eq!((s.load[0], s.uptime), (1.2, 0));
    }

    #[test]
    fn uptime_truncates_without_rounding_or_saturating() {
        for secs in [0, 9_007_199_254_740_993, u64::MAX - 1, u64::MAX] {
            let sample = DATA.replace("93212.87", &format!("{secs}.99"));
            assert_eq!(parse(&sample).unwrap().uptime, secs);
        }
        reject(&DATA.replace("93212.87", "18446744073709551616"));
        reject(&DATA.replace("93212.87", "18446744073709551616.00"));
    }

    #[test]
    fn kib_conversion_checks_all_four_fields() {
        let limit = u64::MAX / 1024;
        let sample = DATA.replace("1024", &limit.to_string())
            .replace("256", &limit.to_string())
            .replace("4096 1200", &format!("{limit} {limit}"));
        let s = parse(&sample).unwrap();
        assert_eq!(s.memory_total, limit * 1024);
        assert_eq!(s.memory_used, 0);
        assert_eq!(s.disk_used, limit * 1024);
        for value in ["1024", "256", "4096", "1200"] {
            reject(&DATA.replace(value, &(limit + 1).to_string()));
            reject(&DATA.replace(value, &format!("+{value}")));
        }
        reject(&DATA.replace("256", "000000000000000000256"));
    }

    #[test]
    fn capacities_must_be_positive_and_parts_cannot_exceed_totals() {
        reject(&DATA.replace("1024\navailable 256", "0\navailable 0"));
        reject(&DATA.replace("256", "1025"));
        reject(&DATA.replace("4096 1200", "0 0"));
        reject(&DATA.replace("1200", "4097"));
        let full = parse(&DATA.replace("256", "0").replace("1200", "4096")).unwrap();
        assert_eq!((full.memory_used, full.disk_used), (full.memory_total, full.disk_total));
        let empty = parse(&DATA.replace("256", "1024").replace("1200", "0")).unwrap();
        assert_eq!((empty.memory_used, empty.disk_used), (0, 0));
    }

    #[test]
    fn ticks_reject_total_and_idle_plus_iowait_overflow() {
        let zero = "0 0 0 0 0";
        reject(&with_cpu(zero, &format!("{} 1 0 0 0", u64::MAX)));
        reject(&with_cpu(zero, &format!("0 0 0 {} 1", u64::MAX)));
        reject(&with_cpu(zero, "18446744073709551616 0 0 0 0"));
    }

    #[test]
    fn cpu_samples_are_chronological_with_consistent_deltas() {
        let first = "10 0 0 10";
        reject(&with_cpu(first, first));        // no elapsed ticks
        reject(&with_cpu(first, "9 0 0 10"));  // total went backwards
        reject(&with_cpu(first, "12 0 0 9"));  // idle went backwards
        reject(&with_cpu(first, "9 0 0 12"));  // idle delta exceeds elapsed
        assert_eq!(parse(&with_cpu(first, "13 0 0 11")).unwrap().cpu, 75.0);
    }

    #[test]
    fn guest_ticks_are_validated_but_never_counted_twice() {
        let first = "1 1 0 2 0 0 0 0 0 0";
        let second = format!("2 2 0 3 1 0 0 0 {} {}", u64::MAX, u64::MAX);
        assert_eq!(parse(&with_cpu(first, &second)).unwrap().cpu, 50.0);
        reject(&with_cpu(first, "2 2 0 3 1 0 0 0 1 bad"));
    }

    #[test]
    fn cpu_percent_preserves_integer_alert_thresholds() {
        for busy in 0..=100 {
            let second = format!("{busy} 0 0 {}", 100 - busy);
            let s = parse(&with_cpu("0 0 0 0", &second)).unwrap();
            assert_eq!(s.cpu, f64::from(busy));
        }
    }

    #[test]
    fn cpu_percent_stays_in_range_even_for_large_counters() {
        for elapsed in [1, 3, 100, 9_007_199_254_740_976, u64::MAX] {
            for idle in [0, 1, elapsed / 2, elapsed - 1, elapsed] {
                let second = format!("{} 0 0 {idle}", elapsed - idle);
                let cpu = parse(&with_cpu("0 0 0 0", &second)).unwrap().cpu;
                assert!((0.0..=100.0).contains(&cpu), "{elapsed} {idle} {cpu}");
                if idle == 0 { assert_eq!(cpu, 100.0); }
                if idle == elapsed { assert_eq!(cpu, 0.0); }
            }
        }
    }

    #[cfg(target_os="linux")]
    #[test]
    #[ignore = "runs standard Linux sampling commands against the local system"]
    fn local_linux_sample() {
        let out = std::process::Command::new("sh").arg("-c").arg(COLLECT).output().unwrap();
        assert!(out.status.success());
        let s = parse(std::str::from_utf8(&out.stdout).unwrap()).unwrap();
        assert!((0.0..=100.0).contains(&s.cpu));
    }
}

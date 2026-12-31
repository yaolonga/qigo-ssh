//! Desktop-only capacity snapshot. POSIX df has no quoting protocol for
//! whitespace in names, so accept only the unambiguous six-field subset.
use crate::{contains_text_controls, Remote, Result};
use serde::Serialize;
use std::collections::HashSet;

const COLLECT: &str = r"env LC_ALL=C df -P -k && printf 'HARBOR_DISKS_END\n'";
const END: &str = "HARBOR_DISKS_END\n";
const HEADER: [&str; 7] = ["Filesystem", "1024-blocks", "Used", "Available", "Capacity", "Mounted", "on"];
const MAX_OUTPUT: u64 = 512 * 1024;
const MAX_ROWS: usize = 2048;
const MAX_LINE: usize = 16 * 1024;
const MAX_NAME: usize = 4096;
const INVALID: &str = "文件系统列表格式异常，请确认远端支持 POSIX 格式的 df -P -k";
const BAD_ROW: &str = "文件系统字段异常或超限，来源和挂载点不能含空白字符，未更新列表";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Filesystem {
    source: String,
    mount_point: String,
    total_kib: u64,
    used_kib: u64,
    available_kib: u64,
    use_percent: u8,
}

impl Remote {
    pub fn list_filesystems(&self) -> Result<Vec<Filesystem>> {
        let (output, code) = self.run_with_reader(COLLECT, |channel| read_output(channel))?;
        Filesystem::parse_output(&output, code)
    }
}

impl Filesystem {
    /// Parse the complete UTF-8 reply to the desktop `df -P -k` query,
    /// including the final `HARBOR_DISKS_END\n` line. No command is run.
    /// Failure invalidates the entire snapshot and never echoes remote text.
    pub fn parse_output(output: &str, code: i32) -> Result<Vec<Self>> {
        parse(output, code)
    }
}

fn read_output(reader: impl std::io::Read) -> Result<String> {
    String::from_utf8(ops_core::limited_bytes(reader, MAX_OUTPUT)?).map_err(|_| INVALID.into())
}

fn failure(code: i32) -> &'static str {
    match code {
        127 => "远端找不到 df 命令，请检查安装和命令路径",
        126 => "远端无法执行 df，请检查当前账号权限",
        124 => "读取文件系统容量超时，请稍后手动刷新",
        255 => "连接已断开，请重新连接",
        _ => "查询文件系统容量失败，请检查远端 df 版本、挂载状态和权限",
    }
}

fn fields(line: &str) -> Option<impl Iterator<Item = &str>> {
    if line.len() > MAX_LINE || contains_text_controls(line) ||
        line.starts_with(' ') || line.ends_with(' ') {
        return None;
    }
    Some(line.split(' ').filter(|field| !field.is_empty()))
}

// Hangul fillers, blank Braille and variation selectors may accompany text
// but cannot form a component by themselves. Leave '/' and repeated slashes intact.
fn blank_component(part: &str) -> bool {
    !part.is_empty() && part.chars().all(|c| matches!(c,
        '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
        '\u{180b}'..='\u{180d}' | '\u{180f}' |
        '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}'))
}

// UTF-8 permits the 32 noncharacters here and the last two scalars of each plane.
fn is_noncharacter(c: char) -> bool {
    matches!(c, '\u{fdd0}'..='\u{fdef}') || (c as u32 & 0xffff) >= 0xfffe
}

// Reject noncharacters and hidden formats instead of stripping bytes:
// otherwise distinct mount keys can appear identical in the disk list.
fn valid_name(name: &str) -> bool {
    name.len() <= MAX_NAME && !name.chars().any(|c| {
        c.is_whitespace() || is_noncharacter(c) || matches!(c,
            '\u{00ad}' | '\u{034f}' |
            '\u{17b4}'..='\u{17b5}' | // Khmer inherent vowels.
            '\u{180e}' | '\u{200b}'..='\u{200d}' |
            '\u{2060}'..='\u{2065}' | // Word joiner, invisible operators and reserved U+2065.
            '\u{206a}'..='\u{206f}' | // Deprecated directional formatting controls.
            '\u{feff}' | '\u{fff0}'..='\u{fffb}' | // BOM, reserved and interlinear annotations.
            '\u{13430}'..='\u{1343f}' | // Egyptian hieroglyph format controls.
            '\u{1bca0}'..='\u{1bca3}' | // Shorthand format controls.
            '\u{1d173}'..='\u{1d17a}' | // Musical formatting controls.
            // Tags and reserved default-ignorables, leaving U+E0100..U+E01EF for blank_component.
            '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}')
    }) && !name.split('/').any(blank_component)
}

fn decimal(field: &str, digits: usize) -> Option<u64> {
    if field.len() > digits || !field.bytes().all(|b| b.is_ascii_digit()) { return None; }
    // KiB values cross the IPC boundary as JavaScript numbers.
    field.parse().ok().filter(|&n| n < (1u64 << 53))
}

// df rounds each KiB count up independently. Reserved space need not be
// available to the user. Do not recompute the displayed percent from total.
fn valid_capacity(total: u64, used: u64, available: u64, percent: u64) -> bool {
    if total == 0 || used > total || available > total || used + available > total + 1 ||
        percent > 100 {
        return false;
    }
    if used == 0 { return available > 0 && percent == 0; }
    if available == 0 { return percent == 100; }
    // For positive rounded counts U,A the original ratio lies strictly
    // between (U-1)/(U-1+A) and U/(U+A-1). The reported percent rounds up.
    let denominator = used + available - 1;
    percent > 0 && percent * denominator > 100 * (used - 1) &&
        (percent - 1) * denominator < 100 * used
}

fn parse_row(line: &str) -> Option<Filesystem> {
    let mut columns = fields(line)?;
    let source = columns.next()?;
    let total_kib = decimal(columns.next()?, 16)?;
    let used_kib = decimal(columns.next()?, 16)?;
    let available_kib = decimal(columns.next()?, 16)?;
    let percent = decimal(columns.next()?.strip_suffix('%')?, 3)?;
    let mount = columns.next()?;
    if columns.next().is_some() || !mount.starts_with('/') || !valid_name(source) || !valid_name(mount) ||
        !valid_capacity(total_kib, used_kib, available_kib, percent) {
        return None;
    }
    Some(Filesystem {
        source: source.into(), mount_point: mount.into(), total_kib, used_kib,
        available_kib, use_percent: percent as u8,
    })
}

fn parse(output: &str, code: i32) -> Result<Vec<Filesystem>> {
    if output.len() as u64 > MAX_OUTPUT { return Err("文件系统列表超过 512 KiB 限制".into()); }
    if code != 0 { return Err(failure(code).into()); }
    let data = output.strip_suffix(END).ok_or("未收到完整的文件系统列表，请检查 df 或连接状态")?;
    if !data.ends_with('\n') { return Err(INVALID.into()); }
    let mut lines = data.split_terminator('\n');
    let header = lines.next().and_then(fields).ok_or(INVALID)?;
    if !header.eq(HEADER) { return Err(INVALID.into()); }
    let mut rows = Vec::new();
    let mut mounts = HashSet::new();
    for line in lines {
        if rows.len() >= MAX_ROWS { return Err("文件系统列表超过 2048 项限制".into()); }
        let row = parse_row(line).ok_or(BAD_ROW)?;
        if !mounts.insert(row.mount_point.clone()) {
            return Err("文件系统列表包含重复挂载点，未更新列表".into());
        }
        rows.push(row);
    }
    // GNU df without operands fails if no filesystems were processed.
    if rows.is_empty() { return Err("远端未返回文件系统记录，请检查 df 输出".into()); }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const HEAD: &str = "Filesystem     1024-blocks  Used Available Capacity Mounted on\n";
    const ROOT: &str = "overlay           10000  9000       500  95% /\n";

    fn reply(data: &str) -> Result<Vec<Filesystem>> {
        parse(&format!("{HEAD}{data}{END}"), 0)
    }

    #[test]
    fn command_is_fixed_and_distinct_from_the_mcp_allowlist() {
        assert_eq!(COLLECT, r"env LC_ALL=C df -P -k && printf 'HARBOR_DISKS_END\n'");
        assert!(ops_core::allowed_command(COLLECT).is_err());
        assert_eq!(ops_core::allowed_command("df -h").unwrap(), "df -h");
    }

    #[test]
    fn keeps_all_rows_including_overlay_tmpfs_and_repeated_sources() {
        let rows = reply(&format!("{ROOT}/dev/demo 40 36 4 90% /数据\ntmpfs 10 0 10 0% /run\ntmpfs 20 20 0 100% /tmp\n")).unwrap();
        assert_eq!(json!(rows), json!([
            {"source":"overlay","mountPoint":"/","totalKib":10000,"usedKib":9000,"availableKib":500,"usePercent":95},
            {"source":"/dev/demo","mountPoint":"/数据","totalKib":40,"usedKib":36,"availableKib":4,"usePercent":90},
            {"source":"tmpfs","mountPoint":"/run","totalKib":10,"usedKib":0,"availableKib":10,"usePercent":0},
            {"source":"tmpfs","mountPoint":"/tmp","totalKib":20,"usedKib":20,"availableKib":0,"usePercent":100}
        ]));
    }

    #[test]
    fn requires_exact_header_data_and_complete_marker_with_line_breaks() {
        let full = format!("{HEAD}{ROOT}{END}");
        for bad in [String::new(), END.into(), HEAD.into(), format!("{HEAD}{END}"),
                    format!("{HEAD}{ROOT}"), format!("{ROOT}{END}"), full.replace("1024-blocks", "1K-blocks"),
                    full.replace("Capacity", "Use%"), full.replace("Mounted on", "Mounted"),
                    full.replace("\nHARBOR", "HARBOR"), full.trim_end().into(), format!("{full}warning\n"),
                    format!(" {full}"), full.replace("Used", "\tUsed")] {
            assert!(parse(&bad, 0).is_err());
        }
    }

    #[test]
    fn rejects_ambiguous_whitespace_and_malformed_rows_as_a_batch() {
        for bad in ["a b 10 1 9 10% /mnt", "a 10 1 9 10% /mnt data", "a 10 1 9 10% /mnt  20 1 19 5% /x",
                    "a 10 1 9 10% /mnt ", " a 10 1 9 10% /mnt", "a 10 1 9 10% /mnt\u{a0}data",
                    "a\u{3000}b 10 1 9 10% /mnt", "a 10 1 9 10% relative", "a 10 1 9 10%",
                    "a 10 1 10% /mnt", "a 10 1 9 10% /", "", "df: warning", "   "] {
            assert!(reply(&format!("{ROOT}{bad}\n")).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn rejects_a_mount_cut_inside_a_multibyte_character_before_parsing() {
        let reply = format!("{HEAD}{ROOT}disk 1 0 1 0% /数据/📦");
        for missing in 1..'📦'.len_utf8() {
            let truncated = &reply.as_bytes()[..reply.len() - missing];
            assert_eq!(read_output(truncated).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn byte_limit_precedes_utf8_decoding_even_when_the_extra_byte_finishes_a_scalar() {
        let limit = MAX_OUTPUT as usize;
        let mut bytes = vec![b'x'; limit - 3];
        bytes.extend_from_slice("📦".as_bytes());
        assert_eq!(read_output(&bytes[..limit]).unwrap_err(), INVALID);
        assert!(read_output(&bytes[..]).unwrap_err().contains("512 KiB"));
        bytes[limit] = 0xff;
        assert!(read_output(&bytes[..]).unwrap_err().contains("512 KiB"));
    }

    #[test]
    fn interrupted_read_at_the_limit_still_checks_for_trailing_bytes() {
        use std::io::{self, ErrorKind, Read};
        struct InterruptedOnce(bool);
        impl Read for InterruptedOnce {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                if std::mem::take(&mut self.0) { return Err(ErrorKind::Interrupted.into()); }
                Ok(0)
            }
        }

        let full = "x".repeat(MAX_OUTPUT as usize - END.len()) + END;
        let interrupted = || full.as_bytes().chain(InterruptedOnce(true));
        assert_eq!(read_output(interrupted()).unwrap(), full);
        assert!(read_output(interrupted().chain(&b"\0"[..])).unwrap_err().contains("512 KiB"));
    }

    #[test]
    fn split_reads_preserve_valid_utf8_and_reject_malformed_interior_bytes() {
        use std::io::Read;
        let prefix = format!("{HEAD}{ROOT}disk 1 0 1 0% /");
        let full = format!("{prefix}📦\n{END}");
        for offset in 1..'📦'.len_utf8() {
            let (left, right) = full.as_bytes().split_at(prefix.len() + offset);
            assert_eq!(read_output(left.chain(right)).unwrap(), full);
        }
        // Overlong slash, surrogate and a value above U+10FFFF, with a complete tail.
        let tail = format!("dir\n{END}");
        for bad in [&b"\xc0\xaf"[..], b"\xed\xa0\x80", b"\xf4\x90\x80\x80"] {
            let input = prefix.as_bytes().chain(bad).chain(tail.as_bytes());
            assert_eq!(read_output(input).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn complete_marker_does_not_mask_a_final_read_error() {
        use std::io::{self, ErrorKind, Read};
        struct FailedRead(ErrorKind);
        impl Read for FailedRead {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::new(self.0, "fixture diagnostic"))
            }
        }

        let full = format!("{HEAD}{ROOT}{END}");
        for (kind, reason) in [(ErrorKind::TimedOut, "超时"), (ErrorKind::ConnectionReset, "断开")] {
            let error = read_output(full.as_bytes().chain(FailedRead(kind))).unwrap_err();
            assert!(error.contains(reason));
            assert!(!error.contains("fixture diagnostic"));
        }
    }

    #[test]
    fn rejects_invalid_utf8_controls_and_direction_overrides() {
        assert!(read_output(&[0xff][..]).is_err());
        for c in ['\0','\t','\x1b','\r','\n','\x7f','\u{85}','\u{061c}','\u{200f}',
                  '\u{2028}','\u{2029}','\u{202d}','\u{202e}','\u{2066}','\u{2069}'] {
            for row in [format!("x{c}y 10 1 9 10% /mnt"), format!("x 10 1 9 10% /m{c}nt")] {
                assert!(reply(&format!("{ROOT}{row}\n")).is_err());
            }
        }
    }

    #[test]
    fn checks_kib_precision_and_percent_against_non_reserved_space() {
        for valid in ["3 2 2 50%", "10 1 2 34%", "9007199254740991 9007199254740991 0 100%"] {
            assert!(parse_row(&format!("x {valid} /")).is_some(), "{valid}");
        }
        for bad in ["0 0 0 0%", "10 0 0 0%", "10 11 0 100%", "10 0 11 0%", "10 9 9 50%",
                    "10 0 10 1%", "10 1 0 99%", "10 2 8 0%", "100 5 95 90%", "10 1 9 101%",
                    "10 1 9 10", "10 1 9 10%%", "10 1 9 10.0%", "10 1 9 +10%", "10 1 9 0010%",
                    "10 1 9 -", "10 -1 9 10%", "10 1 -9 10%", "+10 1 9 10%", "1e1 1 9 10%",
                    "10 １ 9 10%", "9007199254740992 1 9 10%", "00000000000000010 1 9 10%"] {
            assert!(reply(&format!("{ROOT}x {bad} /mnt\n")).is_err(), "{bad}");
        }
    }

    #[test]
    fn field_limits_are_utf8_bytes_and_padding_is_bounded() {
        let source = "x".repeat(MAX_NAME - 3) + "盘";
        let mount = "/".to_owned() + &"a".repeat(MAX_NAME - 4) + "文";
        let line = format!("{source} 10 1 9 10% {mount}");
        assert!(parse_row(&line).is_some());
        assert!(parse_row(&format!("x{line}")).is_none());
        assert!(parse_row(&format!("{line}x")).is_none());
        let padded = |size| line.replacen(' ', &" ".repeat(size - line.len() + 1), 1);
        assert!(parse_row(&padded(MAX_LINE)).is_some());
        assert!(parse_row(&padded(MAX_LINE + 1)).is_none());
    }

    #[test]
    fn rejects_bytes_and_rows_over_the_independent_limits_without_truncation() {
        let max = MAX_OUTPUT as usize;
        let bytes = vec![b'x'; max + 1];
        assert_eq!(read_output(&bytes[..max]).unwrap().len(), max);
        assert!(read_output(&bytes[..]).unwrap_err().contains("512 KiB"));
        assert!(parse(&"x".repeat(max + 1), 0).unwrap_err().contains("512 KiB"));
        let rows: String = (0..MAX_ROWS).map(|i| format!("tmpfs 10 1 9 10% /m{i}\n")).collect();
        assert_eq!(reply(&rows).unwrap().len(), MAX_ROWS);
        assert!(reply(&format!("{rows}{ROOT}")).unwrap_err().contains("2048"));
    }

    #[test]
    fn failures_never_echo_remote_text_or_return_partial_results() {
        for (code, reason) in [(127,"找不到 df"), (126,"权限"), (124,"超时"), (255,"断开"), (1,"失败")] {
            let err = parse(&format!("{HEAD}{ROOT}private-fixture\n{END}"), code).unwrap_err();
            assert!(err.contains(reason));
            assert!(!err.contains("private-fixture"));
            assert!(parse(&format!("{HEAD}{ROOT}{END}"), code).is_err());
        }
    }
}

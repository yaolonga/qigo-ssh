//! A desktop snapshot from procps-ng. Separate -o options keep the headers
//! unambiguous. Keep comm last (it can contain spaces) and never request args.
use crate::{contains_text_controls, Remote, Result};
use serde::Serialize;
use std::collections::HashSet;

const COLLECT: &str = "env LC_ALL=C ps -e -ww -o pid=PID -o ppid=PPID -o user:64=USER -o pcpu=CPU -o pmem=MEM -o rss=RSS -o stat=STAT -o etime=ETIME -o comm=COMM --sort=-pcpu";
const HEADER: [&str; 9] = ["PID","PPID","USER","CPU","MEM","RSS","STAT","ETIME","COMM"];
const MAX_OUTPUT: u64 = 512 * 1024;
const MAX_PROCESSES: usize = 2048;
// Include column padding in the byte budget for both header and rows, excluding LF.
const MAX_LINE: usize = 1024;
// JavaScript can represent every integer through 2^53 - 1 exactly.
const MAX_RSS_KIB: u64 = (1u64 << 53) - 1;
const INVALID: &str = "进程列表格式异常，请确认远端为 Linux 且支持 procps-ng 的 ps 命令";
const BAD_ROW: &str = "进程字段缺失、异常或过长，未更新进程列表";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Process {
    pid: u32,
    ppid: u32,
    user: String,
    cpu: f64,
    memory: f64,
    rss_kib: u64,
    stat: String,
    elapsed: String,
    name: String,
}

impl Remote {
    pub fn list_processes(&self) -> Result<Vec<Process>> {
        let (output, code) = self.run_with_reader(COLLECT, |channel| read_output(channel))?;
        Process::parse_output(&output, code)
    }
}

impl Process {
    /// Parse a complete UTF-8 snapshot from the fixed procps-ng query.
    /// Only a successful, LF-terminated header alone represents an empty list.
    /// An invalid row rejects the entire snapshot without quoting remote text.
    pub fn parse_output(output: &str, code: i32) -> Result<Vec<Self>> {
        parse(output, code)
    }
}

fn read_output(reader: impl std::io::Read) -> Result<String> {
    String::from_utf8(ops_core::limited_bytes(reader, MAX_OUTPUT)?).map_err(|_| INVALID.into())
}

fn failure(output: &str, code: i32) -> &'static str {
    const MISSING: &str = "远端找不到 ps 命令，请检查 Linux 环境和命令路径";
    const TIMEOUT: &str = "读取进程状态超时，请稍后手动刷新";
    const DENIED: &str = "没有权限读取进程状态";
    const CLOSED: &str = "连接已断开，请重新连接";
    match code {
        127 => return MISSING,
        124 => return TIMEOUT,
        126 => return DENIED,
        255 => return CLOSED,
        _ => {}
    }

    // stderr is merged with stdout. Even a truncated row can contain a user
    // or command named "timeout". Check for both PID columns so a numbered
    // diagnostic is still recognized. A bare CR can also separate stderr
    // from a partial row. Successful snapshots still require LF.
    for line in output.split(['\r', '\n']).filter(|line| !line.is_empty()) {
        let mut fields = line;
        if (0..2).all(|_| column(&mut fields).and_then(pid).is_some()) { continue; }
        let text = line.to_ascii_lowercase();
        // Ignore fragments like "broken pipeline". For ps, also require a
        // shell or path boundary so "apps: not found" isn't a match.
        let word = |c: char| c.is_alphanumeric() || c == '_';
        let has_phrase = |phrase: &str| {
            text.match_indices(phrase).any(|(i, _)| {
                let before = &text[..i];
                let start = if phrase.starts_with("ps:") {
                    before.is_empty() || before.ends_with([' ', '\t', ':', '/'])
                } else {
                    !before.ends_with(word)
                };
                start && !text[i + phrase.len()..].starts_with(word)
            })
        };
        if has_phrase("ps: not found") || has_phrase("ps: command not found") {
            return MISSING;
        }
        if has_phrase("timed out") || has_phrase("timeout") { return TIMEOUT; }
        if has_phrase("permission denied") || has_phrase("operation not permitted") {
            return DENIED;
        }
        if has_phrase("connection closed") || has_phrase("broken pipe") { return CLOSED; }
    }
    "读取进程状态失败，请确认远端为 Linux 且支持 procps-ng 的 ps 命令"
}

fn digits(field: &str, max_len: usize) -> bool {
    !field.is_empty() && field.len() <= max_len && field.bytes().all(|b| b.is_ascii_digit())
}

fn pid(field: &str) -> Option<u32> {
    if !digits(field, 10) { return None; }
    field.parse::<u32>().ok().filter(|n| *n <= i32::MAX as u32)
}

// Under LC_ALL=C procps prints one decimal or a whole percentage. A
// multithreaded process can use more than one CPU over its lifetime.
fn percent(field: &str) -> Option<f64> {
    let whole = match field.split_once('.') {
        Some((whole, fraction)) if digits(fraction, 1) => whole,
        Some(_) => return None,
        None => field,
    };
    if !digits(whole, 8) { return None; }
    let value = field.parse::<f64>().ok()?;
    value.is_finite().then_some(value)
}

fn valid_elapsed(field: &str) -> bool {
    let (clock, days) = match field.split_once('-') {
        Some((d, clock)) if digits(d, 8) => (clock, true),
        Some(_) => return false,
        None => (field, false),
    };
    let pair = |s: &str, limit: &str| s.len() == 2 && digits(s, 2) && s < limit;
    let Some((left, seconds)) = clock.rsplit_once(':') else { return false; };
    pair(seconds, "60") && match left.split_once(':') {
        Some((hours, minutes)) => pair(hours, "24") && pair(minutes, "60"),
        None => !days && pair(left, "60"),
    }
}

fn valid_stat(field: &str) -> bool {
    let Some((&state, flags)) = field.as_bytes().split_first() else { return false; };
    b"RSDTtZXxKWPI".contains(&state) && flags.len() <= 6 &&
        flags.iter().enumerate().all(|(i, f)| b"<NLsl+".contains(f) && !flags[..i].contains(f))
}

fn is_noncharacter(c: char) -> bool {
    // Unicode reserves this block and the last two code points of every plane.
    matches!(c, '\u{fdd0}'..='\u{fdef}') || (c as u32 & 0xffff) >= 0xfffe
}

fn valid_line(line: &str) -> bool {
    // Match the journal's format controls, except for joiners used in text and emoji.
    line.len() <= MAX_LINE && !contains_text_controls(line)
        && !line.chars().any(|c| is_noncharacter(c) || matches!(c,
            '\u{00ad}' | '\u{034f}' |
            '\u{17b4}'..='\u{17b5}' | // Khmer inherent vowels.
            '\u{180e}' | '\u{200b}' |
            '\u{2060}'..='\u{2065}' | '\u{206a}'..='\u{206f}' |
            '\u{feff}' | '\u{fff0}'..='\u{fffb}' |
            '\u{13430}'..='\u{1343f}' | // Egyptian hieroglyph format controls.
            '\u{1bca0}'..='\u{1bca3}' | // Shorthand format controls.
            '\u{1d173}'..='\u{1d17a}' |
            // Tags and reserved default-ignorables, excluding variation selectors.
            '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}'))
}

fn valid_name(name: &str, max_bytes: usize) -> bool {
    // Hangul fillers and the blank Braille pattern aren't Unicode whitespace.
    // Like joiners and selectors, keep them in text but require other content.
    name.len() <= max_bytes && name.chars().any(|c| {
        !c.is_whitespace() && !matches!(c,
            '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
            '\u{200c}' | '\u{200d}' | '\u{180b}'..='\u{180d}' | '\u{180f}' |
            '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}')
    })
}

// Only ASCII spaces separate fields. Never split or normalize the interior
// of comm, and reject controls before treating any whitespace as padding.
fn column<'a>(line: &mut &'a str) -> Option<&'a str> {
    let (value, rest) = line.trim_start_matches(' ').split_once(' ')?;
    *line = rest;
    Some(value)
}

fn parse_row(mut line: &str) -> Option<Process> {
    if !valid_line(line) { return None; }
    let id = pid(column(&mut line)?)?;
    let ppid = pid(column(&mut line)?)?;
    // Compare numeric IDs. A parent may be absent from this snapshot.
    if id == 0 || id == ppid { return None; }
    let user = column(&mut line)?;
    let cpu = percent(column(&mut line)?)?;
    let memory = percent(column(&mut line)?)?;
    let rss = column(&mut line)?;
    let stat = column(&mut line)?;
    let elapsed = column(&mut line)?;
    let name = line.trim_start_matches(' ');
    if !valid_name(user, 64) || user.contains(char::is_whitespace) || memory > 100.0 ||
        !digits(rss, 16) || !valid_stat(stat) || !valid_elapsed(elapsed) ||
        !valid_name(name, 255) {
        return None;
    }
    // Keep KiB exact when represented by a JavaScript number.
    let rss_kib = rss.parse::<u64>().ok().filter(|n| *n <= MAX_RSS_KIB)?;
    Some(Process { pid:id, ppid, user:user.into(), cpu, memory, rss_kib,
        stat:stat.into(), elapsed:elapsed.into(), name:name.into() })
}

fn parse(output: &str, code: i32) -> Result<Vec<Process>> {
    if output.len() as u64 > MAX_OUTPUT { return Err("进程列表超过 512 KiB 限制".into()); }
    if code != 0 { return Err(failure(output, code).into()); }
    if output.trim().is_empty() { return Err("远端未返回进程列表，请检查 ps 或连接状态".into()); }
    // A missing final LF can mean a truncated comm. A complete header by
    // itself is a valid zero-row snapshot, but a blank data row is not.
    if !output.ends_with('\n') { return Err(INVALID.into()); }
    let mut lines = output.split_terminator('\n');
    let header = lines.next().ok_or(INVALID)?;
    if !valid_line(header) || !header.split(' ').filter(|s| !s.is_empty()).eq(HEADER) {
        return Err(INVALID.into());
    }
    let mut rows = Vec::new();
    let mut ids = HashSet::new();
    for line in lines {
        if rows.len() >= MAX_PROCESSES { return Err("进程列表超过 2048 行数据限制".into()); }
        let row = parse_row(line).ok_or(BAD_ROW)?;
        if !ids.insert(row.pid) { return Err("进程列表出现重复 PID，未更新列表".into()); }
        rows.push(row);
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const HEAD: &str = "    PID    PPID USER             CPU MEM     RSS STAT     ETIME COMM\n";
    const ROW: &str = "    321       1 sample          143.2 0.7  153600 Rl+   11-07:13:59 demo  worker\n";

    #[test]
    fn fixed_command_and_nine_fields_only() {
        let fields: Vec<_> = COLLECT.split(" -o ").skip(1)
            .map(|field| field.split('=').next().unwrap()).collect();
        assert_eq!(fields, ["pid","ppid","user:64","pcpu","pmem","rss","stat","etime","comm"]);
        assert!(COLLECT.ends_with(" -o comm=COMM --sort=-pcpu"));
        for command in [COLLECT, "ps", "ps -e"] {
            assert!(ops_core::allowed_command(command).is_err());
        }
        let rows = parse(&format!("{HEAD}{ROW}1 0 1001 0 0.0 0 S<s 00:22 虚构任务\n"), 0).unwrap();
        assert_eq!(json!(rows), json!([
            {"pid":321,"ppid":1,"user":"sample","cpu":143.2,"memory":0.7,"rssKib":153600,
             "stat":"Rl+","elapsed":"11-07:13:59","name":"demo  worker"},
            {"pid":1,"ppid":0,"user":"1001","cpu":0.0,"memory":0.0,"rssKib":0,
             "stat":"S<s","elapsed":"00:22","name":"虚构任务"}
        ]));
    }

    #[test]
    fn only_a_complete_header_can_mean_zero_processes() {
        assert!(parse(HEAD, 0).unwrap().is_empty());
        for value in ["", "\n", "  \n"] {
            assert!(parse(value, 0).unwrap_err().contains("未返回"));
        }
        for value in [ROW, "PID PPID USER\n", "PID PPID USER CPU MEM RSS STAT ETIME ARGS\n",
                      HEAD.trim_end(), "warning\n"] {
            assert_eq!(parse(value, 0).unwrap_err(), INVALID);
        }
        assert!(parse(format!("{HEAD}{ROW}").trim_end(), 0).is_err());
        assert!(parse(HEAD, 1).is_err());
        assert!(parse("", 1).unwrap_err().contains("失败"));
    }

    #[test]
    fn malformed_or_missing_field_invalidates_previous_good_rows() {
        let fields = ["81","1","example","1.5","3.2","8972","S","01:23:45","job"];
        let check_bad = |values: &[&str]| {
            let output = format!("{HEAD}{ROW}{}\n", values.join(" "));
            assert_eq!(parse(&output, 0).unwrap_err(), BAD_ROW, "{values:?}");
        };
        for i in 0..fields.len() {
            let mut shorter = fields.to_vec();
            shorter.remove(i);
            check_bad(&shorter);
        }
        for (i, value) in [
            (0, "0"), (0, "+4"), (0, "4294967296"), (1, "-1"), (1, "12345678901"),
            (2, "two words"), (3, "-0.1"), (3, "NaN"), (3, "1e8"), (3, "1.23"),
            (3, "10."), (3, "999999999"), (4, "100.1"), (4, "0,2"), (4, "inf"),
            (5, "3.4"), (5, "-3"), (5, "9007199254740992"), (6, "?"), (6, "Ss!"),
            (6, "RR"), (6, "Sll"), (7, "24:00:00"), (7, "02:60"), (7, "1-00:00"),
            (7, "05:99:07"), (7, "123456789-01:01:00"), (7, "today"), (8, "   "),
        ] {
            let mut values = fields;
            values[i] = value;
            check_bad(&values);
        }
        check_bad(&[]);
    }

    #[test]
    fn duplicates_use_the_numeric_pid() {
        let other = "0321 0 another 100 1.0 1024 D 00:01 other\n";
        assert!(parse(&format!("{HEAD}{ROW}{other}"), 0).unwrap_err().contains("重复 PID"));
    }

    #[test]
    fn rejects_controls_including_separators_and_bidi_overrides() {
        for c in ['\0','\t','\r','\n','\x1b','\x7f','\u{85}','\u{061c}','\u{200e}','\u{200f}',
                  '\u{2028}','\u{2029}','\u{202a}','\u{202e}','\u{2066}','\u{2069}'] {
            for fixture in [format!("{HEAD}{ROW}"), format!("{c}{HEAD}")] {
                let dirty = fixture.replace("sample", &format!("a{c}b"));
                assert!(parse(&dirty, 0).is_err());
            }
            assert!(parse(&format!("{HEAD}1{c} 0 user 0 0 0 S 00:00 ok\n"), 0).is_err());
            assert!(parse(&format!("{HEAD}1 0 user 0 0 0 S 00:00 bad{c}name\n"), 0).is_err());
        }
        assert!(read_output(&b"bad\xff"[..]).is_err());
    }

    #[test]
    fn truncated_multibyte_comm_never_yields_a_partial_snapshot() {
        let prefix = format!("{HEAD}{ROW}42 1 demo 0 0 0 S 00:01 task");
        for suffix in ["é", "文", "🧑"] {
            let complete = format!("{prefix}{suffix}\n");
            let bytes = complete.as_bytes();
            for cut in 1..suffix.len() {
                let partial = &bytes[..prefix.len() + cut];
                assert_eq!(read_output(partial).unwrap_err(), INVALID);
            }
            assert_eq!(parse(&read_output(bytes).unwrap(), 0).unwrap().len(), 2);
        }
    }

    #[test]
    fn a_read_error_after_the_last_lf_is_not_a_clean_eof() {
        use std::io::{self, ErrorKind, Read};

        struct FailedRead(ErrorKind);
        impl Read for FailedRead {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::new(self.0, "fixture-only"))
            }
        }

        let full = format!("{HEAD}{ROW}");
        for prefix in ["", HEAD, full.trim_end(), &full] {
            for (kind, expected) in [
                (ErrorKind::TimedOut, "超时"),
                (ErrorKind::UnexpectedEof, "断开"),
                (ErrorKind::ConnectionReset, "断开"),
            ] {
                let error = read_output(prefix.as_bytes().chain(FailedRead(kind))).unwrap_err();
                assert!(error.contains(expected) && !error.contains("fixture-only"));
            }
        }
    }

    #[test]
    fn interrupted_reads_do_not_end_empty_or_full_snapshots() {
        use std::io::{self, ErrorKind, Read};

        struct InterruptOnce(bool);
        impl Read for InterruptOnce {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                if self.0 { return Ok(0); }
                self.0 = true;
                Err(ErrorKind::Interrupted.into())
            }
        }

        let read = |prefix: &[u8], tail: &[u8]| {
            read_output(prefix.chain(InterruptOnce(false)).chain(tail))
        };
        let empty = read(b"", b"").unwrap();
        assert!(parse(&empty, 0).unwrap_err().contains("未返回"));
        let header = read(b"", HEAD.as_bytes()).unwrap();
        assert!(parse(&header, 0).unwrap().is_empty());
        let full = read(HEAD.as_bytes(), ROW.as_bytes()).unwrap();
        assert_eq!(parse(&full, 0).unwrap().len(), 1);

        // A retry after the last allowed byte must still check for excess data.
        let exact = vec![b' '; MAX_OUTPUT as usize];
        assert_eq!(read(&exact, b"").unwrap().len(), exact.len());
        assert!(read(&exact, b"\n").unwrap_err().contains("512 KiB"));
    }

    #[test]
    fn a_split_cesu8_surrogate_pair_is_not_a_utf8_name() {
        use std::io::Read;

        // U+1F600 in CESU-8 (two encoded surrogates), then in UTF-8.
        let cesu = b"\xed\xa0\xbd\xed\xb8\x80";
        for (start, end) in [
            ("42 1 ", " 0 0 0 R 00:01 job\n"),
            ("42 1 demo 0 0 0 R 00:01 ", "\n"),
        ] {
            let prefix = format!("{HEAD}{start}");
            let suffix = format!("{end}{ROW}");
            let read = |left: &[u8], right: &[u8]| {
                read_output(prefix.as_bytes().chain(left).chain(right).chain(suffix.as_bytes()))
            };
            for split in 1..cesu.len() {
                assert_eq!(read(&cesu[..split], &cesu[split..]).unwrap_err(), INVALID);
            }
            let (left, right) = "😀".as_bytes().split_at(2);
            assert_eq!(parse(&read(left, right).unwrap(), 0).unwrap().len(), 2);
        }
    }

    #[test]
    fn split_utf8_is_valid_but_broken_continuations_before_lf_are_not() {
        use std::io::Read;

        let output = format!("{HEAD}{ROW}42 1 测试 0 0 0 S 00:01 é🧑\n");
        let bytes = output.as_bytes();
        for split in 1..bytes.len() {
            if output.is_char_boundary(split) { continue; }
            let (left, right) = bytes.split_at(split);
            assert_eq!(read_output(left.chain(right)).unwrap(), output);
            assert_eq!(read_output(left.chain(&b"\n"[..])).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn malformed_utf8_between_complete_rows_is_not_replaced_or_skipped() {
        use std::io::Read;

        let head = format!("{HEAD}{ROW}42 1 demo 0 0 0 R 00:01 任");
        let tail = "务\n43 1 demo 0 0 0 R 00:03 last\n";
        for malformed in [
            &b"\xc0\x80"[..],         // Overlong NUL.
            &b"\xe0\x80\x8a"[..],     // Overlong LF.
            &b"\xed\xa0\x80"[..],     // Surrogate.
            &b"\xf4\x90\x80\x80"[..], // Above U+10FFFF.
            &b"\xf0\x9f\x92"[..],     // Interrupted by the next character.
        ] {
            for split in 1..malformed.len() {
                let (left, right) = malformed.split_at(split);
                let input = head.as_bytes().chain(left).chain(right).chain(tail.as_bytes());
                assert_eq!(read_output(input).unwrap_err(), INVALID);
            }
        }
    }

    #[test]
    fn completing_a_split_scalar_one_byte_over_the_limit_is_still_oversized() {
        use std::io::{repeat, Read};

        for scalar in ["é", "文", "🧑"] {
            let (prefix, last) = scalar.as_bytes().split_at(scalar.len() - 1);
            let input = || repeat(b' ').take(MAX_OUTPUT - prefix.len() as u64).chain(prefix);
            assert_eq!(read_output(input()).unwrap_err(), INVALID);
            assert!(read_output(input().chain(last)).unwrap_err().contains("512 KiB"));
        }
    }

    #[test]
    fn a_diagnostic_at_the_limit_cannot_hide_an_invalid_extra_byte() {
        use std::io::Read;

        let diagnostic = b"\rPermission denied";
        let prefix = format!("{HEAD}42 1 demo 0 0 0 S 00:01 ");
        let input = || {
            let padding = MAX_OUTPUT as usize - prefix.len() - diagnostic.len();
            prefix.as_bytes().chain(std::io::repeat(b'x').take(padding as u64))
                .chain(&diagnostic[..])
        };
        let exact = read_output(input()).unwrap();
        assert_eq!(exact.len() as u64, MAX_OUTPUT);
        assert_eq!(parse(&exact, 1).unwrap_err(), "没有权限读取进程状态");

        let mut tail = &b"\xff\nunread"[..];
        let error = read_output(input().chain(&mut tail)).unwrap_err();
        assert!(error.contains("512 KiB"));
        assert_eq!(tail, b"\nunread");
    }

    #[test]
    fn field_limits_are_utf8_byte_limits() {
        let user = "a".repeat(64);
        let name = "文".repeat(85);
        let row = format!("{HEAD}1 0 {user} 200 100.0 0 I 01:02:03 {name}\n");
        assert_eq!(parse(&row, 0).unwrap().len(), 1);
        for value in [user, name] {
            assert_eq!(parse(&row.replace(&value, &(value.clone()+"x")), 0).unwrap_err(), BAD_ROW);
        }
    }

    #[test]
    fn wire_bytes_and_data_lines_are_limited_independently() {
        let exact = " ".repeat(MAX_OUTPUT as usize - HEAD.len()) + HEAD;
        // The reader accepts the exact byte limit, but this header alone is too long.
        let output = read_output(exact.as_bytes()).unwrap();
        assert_eq!(parse(&output, 0).unwrap_err(), INVALID);
        let extra = format!(" {exact}");
        assert!(read_output(extra.as_bytes()).unwrap_err().contains("512 KiB"));
        assert!(parse(&extra, 0).unwrap_err().contains("512 KiB"));
        let mut lines = HEAD.to_owned();
        for id in 1..=MAX_PROCESSES { lines.push_str(&format!("{id} 0 test 0 0 0 Z 00:00 job\n")); }
        assert_eq!(parse(&lines, 0).unwrap().len(), MAX_PROCESSES);
        lines.push_str("2049 0 test 0 0 0 Z 00:00 extra\n");
        assert!(parse(&lines, 0).unwrap_err().contains("2048"));
    }

    #[test]
    fn exit_errors_are_local_and_never_echo_diagnostics() {
        for (code, text, expected) in [(127, "env: ps: No such file or directory", "找不到"),
            (1, "ps: illegal option", "Linux"), (1, "Permission denied", "权限"),
            (124, "", "超时"), (1, "timed out", "超时"), (255, "closed", "断开")] {
            let message = parse(&format!("{text} fixture-only"), code).unwrap_err();
            assert!(message.contains(expected) && !message.contains("fixture-only"));
        }
    }
}

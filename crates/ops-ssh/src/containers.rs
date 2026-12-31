//! Only the selected fields cross SSH. Use the target's local socket even if
//! its default Docker context points elsewhere. A successful empty docker ps
//! emits no rows, so require a final marker as well as the SSH exit status.
use crate::{contains_text_controls, Remote, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::net::{IpAddr, Ipv6Addr};

const COLLECT: &str = r#"env LC_ALL=C docker --host=unix:///var/run/docker.sock ps --all --format '{"id":{{json .ID}},"name":{{json .Names}},"image":{{json .Image}},"state":{{json .State}},"status":{{json .Status}},"createdAt":{{json .CreatedAt}},"ports":{{json .Ports}}}' && printf 'HARBOR_DOCKER_END\n'"#;
const END: &str = "HARBOR_DOCKER_END\n";
const MAX_OUTPUT: u64 = 512 * 1024;
// Count JSON escapes and padding before deserializing a single record.
const MAX_LINE: usize = 16 * 1024;
const MAX_CONTAINERS: usize = 2048;
const INVALID: &str = "容器列表格式异常，请确认远端 Docker CLI 支持所需的 JSON 模板字段";
const BAD_ROW: &str = "容器字段缺失、异常或过长，未更新容器列表";

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fields {
    id: String,
    name: String,
    image: String,
    state: String,
    status: String,
    created_at: String,
    ports: String,
}

#[derive(Debug, Serialize)]
pub struct Container {
    #[serde(flatten)]
    fields: Fields,
    group: &'static str,
}

impl Container {
    /// Parse the complete UTF-8 output of the fixed Docker query, including
    /// its final marker. A failed command or any invalid row rejects the batch.
    pub fn parse_output(output: &str, code: i32) -> Result<Vec<Self>> {
        parse(output, code)
    }
}

impl Remote {
    pub fn list_containers(&self) -> Result<Vec<Container>> {
        let (output, code) = self.run_with_reader(COLLECT, |channel| read_output(channel))?;
        Container::parse_output(&output, code)
    }
}

fn read_output(reader: impl std::io::Read) -> Result<String> {
    String::from_utf8(ops_core::limited_bytes(reader, MAX_OUTPUT)?).map_err(|_| INVALID.into())
}

// Only inspect diagnostics on failure. Never echo daemon addresses, image
// references, or any other part of the merged stream in a user-facing error.
fn failure(output: &str, code: i32) -> &'static str {
    const MISSING: &str = "远端找不到 docker 命令，请检查安装和命令路径";
    const DENIED: &str = "没有权限读取 Docker 容器，请检查当前用户的套接字访问权限";
    const TIMEOUT: &str = "读取 Docker 容器状态超时，请稍后手动刷新";
    const CLOSED: &str = "连接已断开，请重新连接";
    match code {
        127 => return MISSING,
        126 => return DENIED,
        124 => return TIMEOUT,
        255 => return CLOSED,
        _ => {}
    }

    // stderr may run directly into a partial JSON row. A bare CR can
    // start a new diagnostic, but an escaped CR inside JSON cannot.
    let mut text = String::with_capacity(output.len() + 1);
    for line in output.split(['\r', '\n']) {
        text.push_str(line.split_once('{').map_or(line, |(prefix, _)| prefix));
        text.push('\n');
    }
    text.make_ascii_lowercase();
    // Ignore fragments like "broken pipeline" and shell errors for
    // other executables whose names happen to end in "docker".
    let word = |c: char| c.is_alphanumeric() || c == '_';
    let has_phrase = |phrase: &str| {
        text.match_indices(phrase).any(|(i, _)| {
            let before = &text[..i];
            let start = if phrase.starts_with("docker:") {
                before.is_empty() || before.ends_with([' ', '\t', '\n', ':', '/'])
            } else {
                !before.ends_with(word)
            };
            start && !text[i + phrase.len()..].starts_with(word)
        })
    };
    let has = |phrases: &[&str]| phrases.iter().copied().any(has_phrase);
    if has(&["docker: command not found", "docker: not found"]) {
        MISSING
    } else if has(&["permission denied", "access denied", "operation not permitted",
                    "authorization denied", "not authorized", "forbidden"]) {
        DENIED
    } else if has(&["timed out", "timeout", "deadline exceeded"]) {
        TIMEOUT
    } else if has(&["cannot connect to the docker daemon", "is the docker daemon running",
                    "connection refused", "docker.sock: no such file", "docker.sock: connect: no such file",
                    "failed to connect to the docker"]) {
        "无法连接远端 Docker 守护进程，请检查服务是否运行及默认套接字是否可用"
    } else if has(&["template parsing error", "can't evaluate field", "unknown flag", "template:"]) {
        INVALID
    } else if has(&["connection closed", "broken pipe", "connection reset"]) {
        CLOSED
    } else {
        "读取 Docker 容器状态失败，请检查远端 Docker 服务、版本和访问权限"
    }
}

// Docker renders CreatedAt as "YYYY-MM-DD HH:MM:SS ±HHMM ZONE".
// Validate the numeric part and keep the remote zone text for display.
fn valid_created_at(value: &str) -> bool {
    let Some((stamp, zone)) = value.split_at_checked(25) else { return false; };
    if !zone.is_empty() && (!zone.starts_with(' ') || !has_content(zone)) { return false; }
    if !stamp.bytes().zip(b"0000-00-00 00:00:00 +0000").all(|(b, &pattern)| match pattern {
        b'0' => b.is_ascii_digit(),
        b'+' => b == b'+' || b == b'-',
        other => b == other,
    }) { return false; }
    // The shape check above guarantees ASCII at every byte boundary.
    let Ok(year) = stamp[..4].parse::<u16>() else { return false; };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let last_day = match &stamp[5..7] {
        "02" => if leap { "29" } else { "28" },
        "04" | "06" | "09" | "11" => "30",
        "01" | "03" | "05" | "07" | "08" | "10" | "12" => "31",
        _ => return false,
    };
    let day = &stamp[8..10];
    day >= "01" && day <= last_day && &stamp[11..13] < "24" &&
        &stamp[14..16] < "60" && &stamp[17..19] < "60" && &stamp[21..23] < "24" && &stamp[23..25] < "60"
}

// Compare published ranges by their size without expanding them into ports.
fn port_count(value: &str) -> Option<u16> {
    fn port(s: &str) -> Option<u16> {
        if s.len() > 5 || !s.bytes().all(|b| b.is_ascii_digit()) { return None; }
        s.parse().ok().filter(|&n| n != 0)
    }
    match value.split_once('-') {
        Some((start, end)) => port(end)?.checked_sub(port(start)?)?.checked_add(1),
        None => port(value).map(|_| 1),
    }
}

fn binding_port_count(value: &str) -> Option<u16> {
    // Split at the last colon for both [::]:8080 and older :::8080 output.
    let Some((address, ports)) = value.rsplit_once(':') else { return port_count(value); };
    if let Some(ip) = address.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        ip.parse::<Ipv6Addr>().ok()?;
    } else {
        address.parse::<IpAddr>().ok()?;
    }
    port_count(ports)
}

// Keep the original summary for display and CSV. Check every entry, even
// after a valid mapping. Only published ports can omit the protocol.
fn valid_ports(value: &str) -> bool {
    if value.is_empty() { return true; }
    if value.len() > 2048 { return false; }
    value.split(',').all(|entry| {
        let entry = entry.trim_matches(' ');
        let (ports, has_protocol) = match entry.split_once('/') {
            Some((ports, protocol)) => {
                if !["tcp", "udp", "sctp"].iter().any(|p| protocol.eq_ignore_ascii_case(p)) {
                    return false;
                }
                (ports, true)
            }
            None => (entry, false),
        };
        let Some((binding, target)) = ports.split_once("->") else {
            return has_protocol && port_count(ports).is_some();
        };
        let Some(count) = binding_port_count(binding.trim_end_matches(' ')) else { return false; };
        port_count(target.trim_start_matches(' ')) == Some(count)
    })
}

fn is_noncharacter(c: char) -> bool {
    // Unicode reserves this block and the last two code points of every plane.
    matches!(c, '\u{fdd0}'..='\u{fdef}') || (c as u32 & 0xffff) >= 0xfffe
}

// Include reserved default-ignorable code points as in services.rs. Leave
// U+E0100..U+E01EF available as variation selectors alongside visible text.
fn contains_invalid_text(text: &str) -> bool {
    contains_text_controls(text) || text.chars().any(|c| is_noncharacter(c) || matches!(c,
        '\u{00ad}' | '\u{034f}' | '\u{17b4}'..='\u{17b5}' |
        '\u{180e}' | '\u{200b}'..='\u{200d}' |
        '\u{2060}'..='\u{2065}' | '\u{206a}'..='\u{206f}' |
        '\u{feff}' | '\u{fff0}'..='\u{fffb}' |
        '\u{13430}'..='\u{1343f}' | // Egyptian hieroglyph format controls.
        '\u{1bca0}'..='\u{1bca3}' | // Shorthand format controls.
        '\u{1d173}'..='\u{1d17a}' | // Musical formatting controls.
        '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}'))
}

// As in service names, Hangul fillers, blank Braille and variation selectors
// can accompany text but cannot supply a field or zone name on their own.
fn has_content(text: &str) -> bool {
    text.chars().any(|c| !c.is_whitespace() && !matches!(c,
        '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
        '\u{180b}'..='\u{180d}' | '\u{180f}' |
        '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}'))
}

fn parse_row(line: &str) -> Result<Container> {
    if line.len() > MAX_LINE { return Err("单行容器记录超过 16 KiB 限制".into()); }
    // Serde also accepts positional arrays for structs. Require an object,
    // and check wire text and decoded strings for controls and noncharacters.
    if !line.starts_with('{') || contains_invalid_text(line) { return Err(INVALID.into()); }
    let fields: Fields = serde_json::from_str(line).map_err(|_| INVALID)?;
    let text = |s: &str, limit| s.len() <= limit && has_content(s) && !contains_invalid_text(s);
    if fields.id.len() != 12 || !fields.id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) ||
        fields.name.len() > 255 || !fields.name.starts_with(|c: char| c.is_ascii_alphanumeric()) ||
        !fields.name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) ||
        !text(&fields.image, 512) || fields.image.contains(char::is_whitespace) ||
        !text(&fields.status, 256) || !text(&fields.created_at, 64) || !valid_created_at(&fields.created_at) ||
        !valid_ports(&fields.ports) {
        return Err(BAD_ROW.into());
    }
    // State is a Docker enum. Status is free-form (including health and
    // exit details), and must never determine the counts.
    let group = match fields.state.as_str() {
        "running" => "running",
        "exited" => "stopped",
        "created" | "paused" | "restarting" | "removing" | "dead" => "other",
        _ => return Err(BAD_ROW.into()),
    };
    Ok(Container { fields, group })
}

fn parse(output: &str, code: i32) -> Result<Vec<Container>> {
    if output.len() as u64 > MAX_OUTPUT { return Err("容器列表超过 512 KiB 限制".into()); }
    if code != 0 { return Err(failure(output, code).into()); }
    let data = output.strip_suffix(END).ok_or("未收到完整的 Docker 容器列表，请检查远端命令或连接状态")?;
    if !data.is_empty() && !data.ends_with('\n') { return Err(INVALID.into()); }
    let mut rows = Vec::new();
    let mut ids = HashSet::new();
    for line in data.split_terminator('\n') {
        if rows.len() >= MAX_CONTAINERS { return Err("容器列表超过 2048 项限制".into()); }
        let row = parse_row(line)?;
        if !ids.insert(row.fields.id.clone()) { return Err("容器列表出现重复 ID，未更新列表".into()); }
        rows.push(row);
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn fixture(id: usize) -> Value {
        json!({
            "id":format!("{id:012x}"), "name":format!("worker-{id}"), "image":"demo.invalid/fleet:2.0",
            "state":"running", "status":"Up 2 days (healthy)", "createdAt":"2026-12-24 14:30:00 +0000 UTC",
            "ports":"127.0.0.1:8080->80/tcp, [::1]:8443->443/tcp, 53/udp"
        })
    }

    #[test]
    fn static_all_containers_query_projects_only_display_fields() {
        assert!(COLLECT.starts_with("env LC_ALL=C docker --host=unix:///var/run/docker.sock ps --all --format '"));
        let columns: Vec<_> = COLLECT.split("{{json .").skip(1)
            .map(|part| part.split_once("}}").unwrap().0).collect();
        assert_eq!(columns, ["ID","Names","Image","State","Status","CreatedAt","Ports"]);
        for command in [COLLECT, "docker ps", "docker ps --all"] {
            assert!(ops_core::allowed_command(command).is_err());
        }
        let mut a = fixture(0xabc);
        let mut b = fixture(2);
        b["ports"] = json!("");
        b["state"] = json!("exited");
        b["status"] = json!("Exited (1) 2 hours ago");
        let output = format!("{a}\n{b}\n{END}").replace('>', "\\u003e");
        a["group"] = json!("running");
        b["group"] = json!("stopped");
        assert_eq!(json!(parse(&output, 0).unwrap()), json!([a,b]));
    }

    #[test]
    fn groups_use_machine_state_not_health_or_status_text() {
        for (state, expected) in [("running","running"),("exited","stopped"),("created","other"),
            ("paused","other"),("restarting","other"),("removing","other"),("dead","other")] {
            let mut row = fixture(1);
            row["state"] = json!(state);
            row["status"] = json!("Up 3 minutes (unhealthy)");
            let rows = parse(&format!("{row}\n{END}"), 0).unwrap();
            assert_eq!(rows[0].fields.state, state);
            assert_eq!(rows[0].group, expected);
        }
    }

    #[test]
    fn only_a_successful_complete_response_can_mean_zero_containers() {
        assert!(parse(END, 0).unwrap().is_empty());
        assert!(parse(END, 1).is_err());
        for output in ["", " ", "\n", END.trim_end(), &format!("\n{END}"), &format!("{END}{END}"),
                       &format!("{}{END}",fixture(1)), &format!("{}\n",fixture(1))] {
            assert!(parse(output, 0).is_err());
        }
    }

    #[test]
    fn bad_or_duplicate_rows_never_produce_partial_snapshots() {
        let good = fixture(1);
        let check = |bad: &str| {
            assert!(parse(&format!("{good}\n{bad}\n{END}"), 0).is_err(), "{bad:?}");
        };
        for bad in ["", " ", "null", "warning: test", "{", "{}", "[{}]",
                    r#"["000000000002","worker","test","running","Up","today",""]"#] {
            check(bad);
        }
        check(&fixture(2).to_string().replacen('{', r#"{"id":"000000000002","#, 1));
        for key in fixture(2).as_object().unwrap().keys() {
            let mut row = fixture(2);
            row.as_object_mut().unwrap().remove(key);
            check(&row.to_string());
            row[key] = json!(123);
            check(&row.to_string());
        }
        for (key, value) in [
            ("id","123"), ("id","fffffffffffff"), ("id","g00000000002"), ("id","ABCDEF123456"),
            ("name",""), ("name","-abc"), ("name","a b"), ("image"," "), ("image","bad tag"),
            ("state","Running"), ("state","unknown"), ("state",""), ("status",""), ("createdAt"," "),
            ("ports","  "), ("group","running"), ("labels","unexpected"),
        ] {
            let mut row = fixture(2);
            row[key] = json!(value);
            check(&row.to_string());
        }
        let mut dup = fixture(2);
        dup["id"] = good["id"].clone();
        assert!(parse(&format!("{good}\n{dup}\n{END}"), 0).unwrap_err().contains("重复 ID"));
    }

    #[test]
    fn invalid_utf8_raw_and_json_escaped_controls_are_rejected() {
        assert!(read_output(&b"\xff"[..]).is_err());
        for c in ['\0','\t','\r','\n','\x1b','\x7f','\u{85}','\u{061c}','\u{200e}','\u{200f}',
                  '\u{2028}','\u{2029}','\u{202a}','\u{202e}','\u{2066}','\u{2069}'] {
            let raw = format!("{}{c}\n{END}", fixture(1));
            assert!(parse(&raw, 0).is_err());
            for key in ["id","name","image","state","status","createdAt","ports"] {
                let mut row = fixture(1);
                row[key] = json!(format!("{}{c}",row[key].as_str().unwrap()));
                assert!(parse(&format!("{row}\n{END}"), 0).is_err(), "{key}");
            }
        }
        let escaped = format!("{}\n{END}", fixture(1)).replace("healthy", r"bad\u202ecode");
        assert!(parse(&escaped, 0).is_err());
    }

    #[test]
    fn reader_rejects_incomplete_utf8_even_before_an_intact_trailer() {
        let mut last = fixture(2);
        last["image"] = json!("demo.invalid/🚢:2");
        let output = format!("{}\n{last}\n{END}", fixture(1));
        let offset = output.find('🚢').unwrap();
        let bytes = output.as_bytes();
        for cut in 1..'🚢'.len_utf8() {
            let prefix = &bytes[..offset + cut];
            assert_eq!(read_output(prefix).unwrap_err(), INVALID);
            let damaged = [prefix, &bytes[offset + '🚢'.len_utf8()..]].concat();
            assert_eq!(read_output(&damaged[..]).unwrap_err(), INVALID);
        }
        assert_eq!(read_output(bytes).unwrap(), output);
    }

    #[test]
    fn reader_checks_utf8_across_chunks_with_a_complete_suffix() {
        use std::io::Read;

        let output = format!("{}\n{END}", fixture(1));
        let (head, tail) = output.split_once("healthy").unwrap();
        let read = |bytes: &[u8], cut| {
            let (left, right) = bytes.split_at(cut);
            read_output(head.as_bytes().chain(left).chain(right).chain(tail.as_bytes()))
        };
        for cut in 1..4 {
            assert_eq!(read("🚢".as_bytes(), cut).unwrap(), format!("{head}🚢{tail}"));
        }
        // Overlong NUL, a surrogate, and a value above U+10FFFF.
        for invalid in [&b"\xc0\x80"[..], b"\xed\xa0\x80", b"\xf4\x90\x80\x80"] {
            for cut in 1..invalid.len() {
                assert_eq!(read(invalid, cut).unwrap_err(), INVALID);
            }
        }
    }

    #[test]
    fn reader_checks_the_byte_cap_before_decoding_a_partial_character() {
        use std::io::{self, Read};

        let bytes = "🚢".as_bytes();
        for cut in 1..bytes.len() {
            let read = |len| {
                let padding = io::repeat(b' ').take(MAX_OUTPUT - cut as u64);
                read_output(padding.chain(&bytes[..len]))
            };
            assert_eq!(read(cut).unwrap_err(), INVALID);
            assert!(read(cut + 1).unwrap_err().contains("512 KiB"));
        }
    }

    #[test]
    fn interrupted_read_is_not_eof_inside_the_marker_or_at_the_byte_cap() {
        use std::io::{self, Read};

        struct InterruptOnce(bool);
        impl Read for InterruptOnce {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                if std::mem::take(&mut self.0) {
                    return Err(io::ErrorKind::Interrupted.into());
                }
                Ok(0)
            }
        }

        for cut in 0..END.len() {
            let (head, tail) = END.as_bytes().split_at(cut);
            let partial = read_output(head.chain(InterruptOnce(true))).unwrap();
            assert!(parse(&partial, 0).is_err());
            let complete = read_output(head.chain(InterruptOnce(true)).chain(tail)).unwrap();
            assert!(parse(&complete, 0).unwrap().is_empty());
        }

        let exact = || io::repeat(b' ').take(MAX_OUTPUT - END.len() as u64)
            .chain(END.as_bytes()).chain(InterruptOnce(true));
        assert_eq!(read_output(exact()).unwrap().len() as u64, MAX_OUTPUT);
        assert!(read_output(exact().chain(&b"x"[..])).unwrap_err().contains("512 KiB"));
    }

    #[test]
    fn reader_requires_clean_eof_even_after_the_marker() {
        use std::io::{self, ErrorKind, Read};

        struct Fail(ErrorKind);
        impl Read for Fail {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::new(self.0, "fixture-only"))
            }
        }

        let row = fixture(1).to_string();
        for prefix in ["", END, &row, &format!("{row}\n{END}")] {
            for kind in [ErrorKind::TimedOut, ErrorKind::UnexpectedEof, ErrorKind::ConnectionReset] {
                let error = read_output(prefix.as_bytes().chain(Fail(kind))).unwrap_err();
                assert!(!error.contains("fixture-only") && !error.contains("demo.invalid"));
            }
        }
    }

    #[test]
    fn creation_time_checks_date_clock_and_offset_without_converting_zones() {
        assert!(valid_created_at("2024-02-29 23:59:59 -0330 NST"));
        assert!(valid_created_at("2000-02-29 00:00:00 +0800 +08"));
        for bad in ["yesterday", "2026-02-29 00:00:00 +0000 UTC", "2025-09-31 01:00:00 +0000",
                    "2025-12-01 24:00:00 +0000 UTC", "2025-12-01 23:60:00 +0000 UTC",
                    "2025-12-01 00:00:00 -0460", "2025-12-01 00:00:00 +000文"] {
            let mut row = fixture(2);
            row["createdAt"] = json!(bad);
            assert_eq!(parse(&format!("{row}\n{END}"), 0).unwrap_err(), BAD_ROW);
        }
    }

    #[test]
    fn text_limits_are_measured_in_decoded_utf8_bytes() {
        for (key, limit, suffix) in [("name",255,""), ("image",512,""), ("status",256,"文"),
                                     ("createdAt",64,"")] {
            let mut row = fixture(2);
            let prefix = if key == "createdAt" { "2026-12-24 14:30:00 +0000 " } else { "" };
            let value = prefix.to_owned() + &"x".repeat(limit - prefix.len() - suffix.len()) + suffix;
            row[key] = json!(value);
            assert!(parse(&format!("{row}\n{END}"), 0).is_ok(), "{key}");
            row[key] = json!(value+"x");
            assert_eq!(parse(&format!("{row}\n{END}"), 0).unwrap_err(), BAD_ROW);
        }
        // Both lists are syntactically valid. The last digit crosses the byte cap.
        let mut row = fixture(2);
        let prefix = "22/tcp, ".repeat(255);
        row["ports"] = json!(format!("{prefix}1234/tcp"));
        assert_eq!(row["ports"].as_str().unwrap().len(), 2048);
        assert!(parse(&format!("{row}\n{END}"), 0).is_ok());
        row["ports"] = json!(format!("{prefix}12345/tcp"));
        assert_eq!(parse(&format!("{row}\n{END}"), 0).unwrap_err(), BAD_ROW);
    }

    #[test]
    fn wire_bytes_and_number_of_containers_have_independent_caps() {
        let mut data = String::new();
        for id in 0..MAX_CONTAINERS { data.push_str(&format!("{}\n",fixture(id))); }
        assert_eq!(parse(&format!("{data}{END}"), 0).unwrap().len(), MAX_CONTAINERS);
        let extra = format!("{data}{}\n{END}",fixture(MAX_CONTAINERS));
        assert!(parse(&extra, 0).unwrap_err().contains("2048"));
        // Spread the padding across legal lines, leaving room for the final marker.
        let count = MAX_OUTPUT as usize / MAX_LINE;
        let mut exact = String::new();
        for id in 0..count {
            let width = MAX_LINE - 1 - if id == 0 { END.len() } else { 0 };
            exact.push_str(&format!("{:width$}\n", fixture(id).to_string()));
        }
        exact.push_str(END);
        assert_eq!(exact.len() as u64, MAX_OUTPUT);
        assert_eq!(parse(&read_output(exact.as_bytes()).unwrap(), 0).unwrap().len(), count);
        // Probe exactly one byte past a complete snapshot, even if that
        // byte is invalid UTF-8. Leave the rest of the stream unread.
        let mut stream = std::io::Read::chain(exact.as_bytes(), &b"\xffmore"[..]);
        assert!(read_output(&mut stream).unwrap_err().contains("512 KiB"));
        assert_eq!(*stream.get_ref().1, b"more");
        let large = exact + "x";
        assert!(read_output(large.as_bytes()).unwrap_err().contains("512 KiB"));
        assert!(parse(&large, 1).unwrap_err().contains("512 KiB"));
    }

    #[test]
    fn failed_commands_report_local_errors_without_diagnostics() {
        for (code, output, expected) in [
            (127,"env: docker: No such file or directory","找不到"),
            (126,"","权限"), (1,"permission denied while trying to connect to the Docker daemon socket","权限"),
            (1,"Cannot connect to the Docker daemon at unix:///var/run/docker.sock","守护进程"),
            (1,"dial unix /var/run/docker.sock: connect: connection refused","守护进程"),
            (1,"dial unix /var/run/docker.sock: connect: no such file or directory","守护进程"),
            (1,"template parsing error: can't evaluate field","模板"),
            (124,"","超时"), (1,"context deadline exceeded","超时"), (255,"","断开"),
            (1,"unexpected","失败"),
        ] {
            let message = parse(&format!("{output} fixture-only"), code).unwrap_err();
            assert!(message.contains(expected) && !message.contains("fixture-only"), "{message}");
        }
        assert!(parse(&format!("{}\n{END}",fixture(1)), 1).is_err());
    }
}

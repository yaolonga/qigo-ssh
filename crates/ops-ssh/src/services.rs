//! Desktop only. The shared command runner accepts static literals, never a
//! unit name, a filter or an option supplied by the caller.
use crate::{Remote, Result};
use serde::{de, Deserialize, Serialize};
use std::collections::HashSet;

const COLLECT: &str = "env LC_ALL=C SYSTEMD_COLORS=0 systemctl list-units --type=service --all --output=json --full --no-pager --no-ask-password";
const MAX_LINES: usize = 4096;
const MAX_UNITS: usize = 2048;
const MAX_TEXT: usize = 2048;
const INVALID: &str = "服务列表格式异常，请确认远端 systemctl 支持 list-units 的 JSON 输出";
const BAD_ROW: &str = "服务字段异常、重复或过长，未更新服务列表";
const DENIED: &str = "没有权限读取 systemd 服务状态";
const TIMEOUT: &str = "读取 systemd 服务状态超时，请稍后重试";
const DISCONNECTED: &str = "连接已断开，请重新连接";

#[derive(Debug, Deserialize, Serialize)]
pub struct Service {
    #[serde(rename(deserialize = "unit"))]
    name: String,
    load: String,
    active: String,
    sub: String,
    description: String,
    #[serde(default, rename = "job", deserialize_with = "check_job", skip_serializing)]
    _job: (),
    #[serde(default, rename = "job_id", skip_serializing)]
    _job_id: u32,
    // Flatten also requires named fields instead of accepting positional arrays.
    #[serde(flatten, skip_serializing)]
    _extra: Metadata,
}

impl Remote {
    pub fn list_services(&self) -> Result<Vec<Service>> {
        let (output, code) = self.run_with_reader(COLLECT, |channel| read_output(channel))?;
        Service::parse_output_for_panel(&output, code)
    }
}

enum LongDescription {
    Reject,
    Truncate,
}

impl Service {
    /// Parse a complete systemctl JSON array and exit status without running a command.
    /// Reject the whole snapshot if any description exceeds 2,048 UTF-8 bytes.
    pub fn parse_output(output: &str, code: i32) -> Result<Vec<Self>> {
        parse(output, code, LongDescription::Reject)
    }

    /// As in [Self::parse_output], but fit valid long descriptions into the
    /// desktop's 2,048-byte field including a final ellipsis.
    pub fn parse_output_for_panel(output: &str, code: i32) -> Result<Vec<Self>> {
        parse(output, code, LongDescription::Truncate)
    }

    /// Only the exact active state denotes failure, independently of load and sub.
    pub fn is_failed(&self) -> bool {
        self.active == "failed"
    }
}

fn read_output(reader: impl std::io::Read) -> Result<String> {
    let bytes = ops_core::limited_bytes(reader, ops_core::MAX_OUTPUT)?;
    String::from_utf8(bytes).map_err(|_| INVALID.into())
}

// CR and LF are both JSON whitespace. Count CRLF once and treat a final
// bare CR as a terminator, not the beginning of another empty line.
fn output_lines(output: &str) -> impl Iterator<Item = &str> {
    output.split_terminator('\n').flat_map(|line| {
        line.strip_suffix('\r').unwrap_or(line).split('\r')
    })
}

// stderr and JSON share a stream. Skip quoted fields (even an unfinished
// string) but retain diagnostics on either side. Neither literal CR nor LF
// can occur in a JSON string, so reset quoting at each line boundary.
fn diagnostic_text(output: &str) -> String {
    let mut text = String::with_capacity(output.len() + 1);
    for line in output_lines(output) {
        let mut quoted = false;
        let mut chars = line.chars();
        while let Some(c) = chars.next() {
            match c {
                '\\' if quoted => { chars.next(); }
                '"' => {
                    quoted = !quoted;
                    text.push('"'); // Do not join words across a skipped field.
                }
                _ if !quoted => text.push(c.to_ascii_lowercase()),
                _ => {}
            }
        }
        text.push('\n');
    }
    text
}

// Only classify diagnostics after a failed command. Never return remote text.
fn failure(output: &str, code: i32) -> &'static str {
    const MISSING: &str = "远端找不到 systemctl 命令，请检查系统和命令路径";
    match code {
        127 => return MISSING,
        126 => return DENIED,
        124 => return TIMEOUT,
        255 => return DISCONNECTED,
        _ => {}
    }
    let text = diagnostic_text(output);
    // Ignore fragments such as "timed outside" or "broken pipeline". For
    // systemctl itself, keep the stricter shell/path prefix requirement.
    let word = |c: char| c.is_alphanumeric() || c == '_';
    let has_phrase = |phrase: &str| {
        text.match_indices(phrase).any(|(i, _)| {
            let before = &text[..i];
            let start = if phrase.starts_with("systemctl:") {
                before.is_empty() || before.ends_with([' ', '\t', '\n', ':', '/'])
            } else {
                !before.ends_with(word)
            };
            start && !text[i + phrase.len()..].starts_with(word)
        })
    };
    let has = |phrases: &[&str]| phrases.iter().copied().any(has_phrase);
    if has(&["systemctl: command not found", "systemctl: not found"]) {
        MISSING
    } else if has(&["permission denied", "access denied", "not authorized",
                    "authentication is required", "operation not permitted"]) {
        DENIED
    } else if has(&["timed out", "timeout"]) {
        TIMEOUT
    } else if has(&["not been booted with systemd", "not running systemd", "failed to connect to bus",
                    "failed to get d-bus connection", "failed to connect to system scope bus"]) {
        "远端未使用 systemd 或无法连接系统总线"
    } else if has(&["connection reset", "connection closed", "broken pipe"]) {
        DISCONNECTED
    } else if has(&["unrecognized option", "unknown option", "unknown output", "invalid output"]) {
        INVALID
    } else {
        "读取 systemd 服务状态失败，请检查远端系统和访问权限"
    }
}

fn valid_state(token: &str) -> bool {
    !token.is_empty() && token.len() <= 64 &&
        token.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn is_noncharacter(c: char) -> bool {
    // U+FDD0..U+FDEF and the last two code points of each Unicode plane.
    matches!(c, '\u{fdd0}'..='\u{fdef}') || (c as u32 & 0xffff) >= 0xfffe
}

// Include reserved Default_Ignorable_Code_Point ranges. Keep supplementary
// variation selectors (U+E0100..U+E01EF) subject to has_name_content below.
fn contains_service_controls(text: &str) -> bool {
    crate::contains_text_controls(text) || text.chars().any(|c| is_noncharacter(c) || matches!(c,
        '\u{00ad}' | '\u{034f}' | '\u{17b4}'..='\u{17b5}' | // Khmer inherent vowels.
        '\u{180e}' | '\u{200b}'..='\u{200d}' |
        '\u{2060}'..='\u{2065}' | '\u{206a}'..='\u{206f}' |
        '\u{feff}' | '\u{fff0}'..='\u{fffb}' |
        '\u{13430}'..='\u{1343f}' | // Egyptian hieroglyph format controls.
        '\u{1bca0}'..='\u{1bca3}' | // Shorthand format controls.
        '\u{1d173}'..='\u{1d17a}' |
        '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}'))
}

fn valid_text(text: &str, max_bytes: usize) -> bool {
    text.len() <= max_bytes && !contains_service_controls(text)
}

// A job column can display the job type or be empty. Numeric job IDs are
// unsigned 32-bit integers, unlike arbitrary numbers in vendor metadata.
fn check_job<'de, D: de::Deserializer<'de>>(d: D) -> std::result::Result<(), D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Job {
        Id(u64),
        Kind(String),
    }

    match Option::<Job>::deserialize(d)? {
        None => Ok(()),
        Some(Job::Id(id)) if u32::try_from(id).is_ok() => Ok(()),
        Some(Job::Kind(text)) if valid_text(&text, MAX_TEXT) => Ok(()),
        _ => Err(de::Error::custom(INVALID)),
    }
}

// Variation selectors, Hangul fillers and blank Braille can accompany text
// but cannot supply the entire unit prefix or make an empty template look used.
fn has_name_content(part: &str) -> bool {
    part.chars().any(|c| !matches!(c,
        '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
        '\u{180b}'..='\u{180d}' | '\u{180f}' |
        '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}'))
}

// Preserve unit spelling for display and duplicate detection. Journal requests
// independently enforce their narrower ASCII alphabet on the cached name.
fn valid_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".service") else { return false; };
    if !valid_text(name, 255) { return false; }
    let (prefix, instance) = stem.split_once('@').unwrap_or((stem, ""));
    has_name_content(prefix) && (instance.is_empty() || has_name_content(instance)) &&
        stem.chars().all(|c| c.is_ascii_alphanumeric() || ":._-@\\".contains(c) ||
            (!c.is_ascii() && !c.is_whitespace()))
}

fn valid(unit: &Service) -> bool {
    valid_name(&unit.name) && !contains_service_controls(&unit.description) &&
        valid_state(&unit.load) && valid_state(&unit.active) && valid_state(&unit.sub)
}

// Check even discarded job/vendor fields after JSON decoding. A map of
// Values would let a later duplicate key overwrite an invalid earlier value.
#[derive(Debug)]
struct Metadata;

impl<'de> Deserialize<'de> for Metadata {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        d.deserialize_any(Self)
    }
}

impl<'de> de::Visitor<'de> for Metadata {
    type Value = Self;

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("systemctl metadata")
    }

    fn visit_map<M: de::MapAccess<'de>>(self, mut map: M) -> std::result::Result<Self, M::Error> {
        let mut keys = HashSet::new();
        while let Some(key) = map.next_key::<String>()? {
            if !valid_text(&key, MAX_TEXT) || !keys.insert(key) {
                return Err(de::Error::custom(INVALID));
            }
            map.next_value::<Self>()?;
        }
        Ok(self)
    }

    fn visit_seq<S: de::SeqAccess<'de>>(self, mut seq: S) -> std::result::Result<Self, S::Error> {
        while seq.next_element::<Self>()?.is_some() {}
        Ok(self)
    }

    fn visit_str<E: de::Error>(self, text: &str) -> std::result::Result<Self, E> {
        if !valid_text(text, MAX_TEXT) { return Err(E::custom(INVALID)); }
        Ok(self)
    }

    fn visit_bool<E>(self, _: bool) -> std::result::Result<Self, E> { Ok(self) }
    fn visit_i64<E>(self, _: i64) -> std::result::Result<Self, E> { Ok(self) }
    fn visit_u64<E>(self, _: u64) -> std::result::Result<Self, E> { Ok(self) }
    fn visit_f64<E>(self, _: f64) -> std::result::Result<Self, E> { Ok(self) }
    fn visit_unit<E>(self) -> std::result::Result<Self, E> { Ok(self) }
}

// Fail the entire snapshot: dropping one malformed unit could hide a failure.
// The reader already bounds network input. Bound lines and records separately
// since systemctl can serialize the entire array on a single line.
fn parse(output: &str, code: i32, long_description: LongDescription) -> Result<Vec<Service>> {
    if output.len() > ops_core::MAX_OUTPUT as usize { return Err("服务列表超过 256 KiB 限制".into()); }
    if output_lines(output).nth(MAX_LINES).is_some() { return Err("服务列表超过 4096 行限制".into()); }
    if code != 0 { return Err(failure(output, code).into()); }
    if output.trim().is_empty() { return Err("远端未返回服务列表，请检查 systemctl 或连接状态".into()); }
    let mut units: Vec<Service> = serde_json::from_str(output).map_err(|_| INVALID)?;
    if units.len() > MAX_UNITS { return Err("服务列表超过 2048 项限制".into()); }
    let mut names = HashSet::new();
    for unit in &mut units {
        if !valid(unit) || !names.insert(&unit.name) {
            return Err(BAD_ROW.into());
        }
        // Check the entire decoded description before discarding any suffix.
        let text = &mut unit.description;
        if text.len() > MAX_TEXT {
            if matches!(long_description, LongDescription::Reject) {
                return Err(BAD_ROW.into());
            }
            let end = text.floor_char_boundary(MAX_TEXT - '…'.len_utf8());
            text.truncate(end);
            text.push('…');
        }
    }
    Ok(units)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample() -> serde_json::Value {
        json!({"unit":"demo@blue.service","load":"loaded","active":"active","sub":"running",
               "description":"示例 Web  <b>permission denied</b>", "job":0, "vendor":"ignored"})
    }

    #[test]
    fn reader_rejects_invalid_utf8_instead_of_replacing_bytes() {
        let text = json!([sample()]).to_string();
        assert_eq!(read_output(text.as_bytes()).unwrap(), text);
        let mut bytes = text.into_bytes();
        let pos = bytes.iter().position(|b| !b.is_ascii()).unwrap();
        bytes[pos] = 0xff;
        assert_eq!(read_output(&bytes[..]).unwrap_err(), INVALID);
        assert_eq!(read_output(&b"[\xe7\x95"[..]).unwrap_err(), INVALID);
    }

    #[test]
    fn reader_checks_four_byte_characters_beyond_the_display_limit() {
        let mut unit = sample();
        unit["description"] = json!("a".repeat(MAX_TEXT) + "🛰");
        let output = json!([unit]).to_string();
        let start = output.find('🛰').unwrap();
        for keep in 1..'🛰'.len_utf8() {
            let mut bytes = output.as_bytes().to_vec();
            bytes.drain(start + keep..start + '🛰'.len_utf8());
            assert_eq!(read_output(&bytes[..]).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn reader_rejects_malformed_utf8_chunks_in_a_closed_description() {
        use std::io::Read;

        let mut row = sample();
        row["description"] = json!("x".repeat(MAX_TEXT) + "!tail");
        let text = json!([row]).to_string();
        let (head, tail) = text.split_once('!').unwrap();
        // Overlong NUL and LF, a surrogate pair encoded as CESU-8, and > U+10FFFF.
        for bytes in [b"\xc0\x80".as_slice(), b"\xe0\x80\x8a", b"\xed\xa0\xbd\xed\xbb\xb0",
                      b"\xf4\x90\x80\x80"] {
            for split in 1..bytes.len() {
                let (left, right) = bytes.split_at(split);
                let reader = head.as_bytes().chain(left).chain(right).chain(tail.as_bytes());
                assert_eq!(read_output(reader).unwrap_err(), INVALID);
            }
        }
    }

    #[test]
    fn reader_keeps_the_shared_output_limit() {
        let limit = ops_core::MAX_OUTPUT as usize;
        let bytes = vec![b' '; limit + 1];
        assert_eq!(read_output(&bytes[..limit]).unwrap().len(), limit);
        assert!(read_output(&bytes[..]).unwrap_err().contains("256 KiB"));
    }

    #[test]
    fn reader_resumes_after_interruption_even_when_checking_for_eof() {
        use std::io::{self, ErrorKind, Read};

        struct InterruptOnce(bool);
        impl Read for InterruptOnce {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                if std::mem::take(&mut self.0) {
                    return Err(ErrorKind::Interrupted.into());
                }
                Ok(0)
            }
        }

        let interrupted = |left: &[u8], right: &[u8]| {
            read_output(left.chain(InterruptOnce(true)).chain(right))
        };
        let empty = interrupted(b"", b"").unwrap();
        assert!(Service::parse_output_for_panel(&empty, 0).unwrap_err().contains("未返回"));
        let partial = interrupted(b"[", b"").unwrap();
        assert_eq!(Service::parse_output_for_panel(&partial, 0).unwrap_err(), INVALID);
        let array = interrupted(b"[", b"]").unwrap();
        assert!(Service::parse_output_for_panel(&array, 0).unwrap().is_empty());

        let full = " ".repeat(ops_core::MAX_OUTPUT as usize - 2) + "[]";
        assert_eq!(interrupted(full.as_bytes(), b"").unwrap(), full);
        assert!(interrupted(full.as_bytes(), b"\n").unwrap_err().contains("256 KiB"));
    }

    #[test]
    fn reader_stops_at_the_extra_byte_even_inside_a_multibyte_character() {
        let limit = ops_core::MAX_OUTPUT as usize;
        let text = " ".repeat(limit - 3) + "[]🛰tail";
        assert_eq!(read_output(&text.as_bytes()[..limit]).unwrap_err(), INVALID);
        let mut reader = std::io::Cursor::new(text.as_bytes());
        assert!(read_output(&mut reader).unwrap_err().contains("256 KiB"));
        assert_eq!(reader.position(), ops_core::MAX_OUTPUT + 1);
    }

    #[test]
    fn reader_reassembles_split_metadata_but_rejects_eof_inside_a_character() {
        use std::io::Read;

        let mut row = sample();
        row["vendor"] = json!([{"é界🛰":0}]);
        let text = json!([row]).to_string();
        for c in ['é', '界', '🛰'] {
            let start = text.find(c).unwrap();
            for split in 1..c.len_utf8() {
                let (head, tail) = text.as_bytes().split_at(start + split);
                assert_eq!(read_output(head.chain(tail)).unwrap(), text);
                assert_eq!(read_output(head).unwrap_err(), INVALID);
            }
        }
    }

    #[test]
    fn reader_requires_clean_eof_even_after_a_complete_array_at_the_byte_limit() {
        use std::io::{self, ErrorKind, Read};

        struct Fail(ErrorKind);
        impl Read for Fail {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::new(self.0, "fixture-only"))
            }
        }

        let text = json!([sample()]).to_string();
        let full = " ".repeat(ops_core::MAX_OUTPUT as usize - text.len()) + &text;
        assert_eq!(read_output(full.as_bytes()).unwrap(), full);
        for prefix in ["[]", &text[..text.len() - 1], &text, &full] {
            for kind in [ErrorKind::TimedOut, ErrorKind::UnexpectedEof] {
                let error = read_output(prefix.as_bytes().chain(Fail(kind))).unwrap_err();
                assert!(!error.contains("fixture-only") && !error.contains(".service"));
            }
        }
    }

    #[test]
    fn only_selected_fields_reach_the_desktop() {
        let units = Service::parse_output(&json!([sample()]).to_string(), 0).unwrap();
        assert_eq!(json!(units), json!([{"name":"demo@blue.service","load":"loaded","active":"active",
            "sub":"running","description":"示例 Web  <b>permission denied</b>"}]));
        assert!(ops_core::allowed_command(COLLECT).is_err());
        assert!(ops_core::allowed_command("systemctl list-units").is_err());
    }

    #[test]
    fn failed_inactive_and_exited_are_distinct() {
        let units = Service::parse_output(r#"[
            {"unit":"broken.service","load":"error","active":"failed","sub":"failed","description":""},
            {"unit":"off.service","load":"masked","active":"inactive","sub":"dead","description":"未启动"},
            {"unit":"one\\x2dshot.service","load":"loaded","active":"active","sub":"exited","description":"一次性"}
        ]"#, 0).unwrap();
        assert_eq!(units[0].active, "failed");
        assert_eq!(units[1].load, "masked");
        assert_eq!(units[1].sub, "dead");
        assert_eq!(units[2].sub, "exited");
    }

    #[test]
    fn empty_array_is_valid_but_missing_output_is_not() {
        assert!(Service::parse_output("[]\n", 0).unwrap().is_empty());
        for text in ["", " \n"] { assert!(Service::parse_output(text, 0).unwrap_err().contains("未返回")); }
    }

    #[test]
    fn bad_row_or_duplicate_rejects_the_whole_snapshot() {
        for text in ["x.service loaded active running example", "[\n{", "{}", "[null]", "[{\"unit\":1}]",
                     r#"[["x.service","loaded","active","running","wrong format"]]"#] {
            assert_eq!(Service::parse_output(text, 0).unwrap_err(), INVALID);
        }
        for (key, value) in [("unit", "x.socket"), ("unit", ".service"), ("unit", "bad name.service"),
            ("active", ""), ("load", "not loaded"), ("sub", "a\tb"), ("description", "b\nc"),
            ("description", "bad\u{202e}"), ("description", "\x1b[2J")] {
            let mut bad = sample();
            bad["unit"] = json!("other.service");
            bad[key] = json!(value);
            assert!(Service::parse_output(&json!([sample(),bad]).to_string(), 0).is_err(), "{key}");
        }
        assert!(Service::parse_output(&json!([sample(),sample()]).to_string(), 0).is_err());
    }

    #[test]
    fn field_limits_count_utf8_bytes() {
        for (key, limit, suffix) in [("unit",255,".service"),("active",64,""),("load",64,""),
                                      ("sub",64,""),("description",2048,"文")] {
            let mut row = sample();
            row[key] = json!("a".repeat(limit - suffix.len()) + suffix);
            assert!(Service::parse_output(&json!([row]).to_string(), 0).is_ok());
            row[key] = json!("a".repeat(limit - suffix.len() + 1) + suffix);
            assert!(Service::parse_output(&json!([row]).to_string(), 0).is_err());
        }
    }

    #[test]
    fn byte_line_and_compact_array_limits_are_independent() {
        let max = " ".repeat(ops_core::MAX_OUTPUT as usize - 2) + "[]";
        assert!(Service::parse_output(&max, 0).is_ok());
        assert!(Service::parse_output(&(max + " "), 0).unwrap_err().contains("KiB"));
        assert!(Service::parse_output(&("\n".repeat(MAX_LINES) + "[]"), 0).unwrap_err().contains("行"));
        let rows: Vec<_> = (0..=MAX_UNITS).map(|i| json!({
            "unit":format!("{i}.service"),"load":"loaded","active":"active","sub":"running","description":""
        })).collect();
        assert!(Service::parse_output(&json!(&rows[..MAX_UNITS]).to_string(), 0).is_ok());
        assert!(Service::parse_output(&json!(rows).to_string(), 0).unwrap_err().contains("2048 项"));
    }

    #[test]
    fn failure_messages_are_local_and_do_not_echo_diagnostics() {
        for (code, message, expected) in [
            (1, "System has not been booted with systemd as init system (PID 1)", "未使用 systemd"),
            (1, "Failed to connect to bus: No such file or directory", "系统总线"),
            (127, "env: systemctl: No such file or directory", "找不到"),
            (1, "Failed to list units: Access denied", "权限"),
            (126, "", "权限"),
            (1, "Failed to connect to bus: Permission denied", "权限"),
            (1, "Failed to connect to bus: Connection timed out", "超时"),
            (255, "connection closed", "断开"),
            (1, "unrecognized option", "JSON"),
            (1, "unexpected", "读取 systemd 服务状态失败"),
        ] {
            let error = Service::parse_output(&format!("{message}\nfixture-only.service"), code).unwrap_err();
            assert!(error.contains(expected) && !error.contains("fixture"), "{error}");
        }
    }
}

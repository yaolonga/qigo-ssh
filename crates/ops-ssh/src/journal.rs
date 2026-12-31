//! Read the selected system service's journal on its desktop command connection.
use crate::{audit::Action, contains_text_controls, ChannelCommand, Remote, Result, Service};
use serde::{de, Deserialize, Serialize};
use std::collections::HashSet;

const MAX_OUTPUT: u64 = 1024 * 1024;
const MAX_LINE: usize = 16 * 1024;
const MAX_DATE_MS: u64 = 8_640_000_000_000_000;
const INVALID: &str = "日志格式异常或含控制字符，未更新";
const INVALID_UNIT: &str = "服务名不受支持或已不在列表中，请刷新服务列表";

// journalctl's JSON output is line framed. Invisible format characters are
// rejected along with the controls already shared by the other text parsers.
// Ordinary Unicode, including CJK and emoji, remains valid journal text.
fn contains_journal_controls(text: &str) -> bool {
    contains_text_controls(text) || text.chars().any(|c| matches!(c,
        '\u{00ad}' | '\u{034f}' |
        '\u{17b4}'..='\u{17b5}' | // Khmer inherent vowels.
        '\u{180e}' | '\u{200b}'..='\u{200d}' |
        '\u{2060}'..='\u{2065}' | // Word joiner, invisible operators and reserved U+2065.
        '\u{206a}'..='\u{206f}' | // Deprecated directional formatting controls.
        '\u{feff}' | '\u{fff0}'..='\u{fffb}' | // BOM, reserved and interlinear annotations.
        '\u{13430}'..='\u{1343f}' | // Egyptian hieroglyph format controls.
        '\u{1bca0}'..='\u{1bca3}' | // Shorthand format controls.
        '\u{1d173}'..='\u{1d17a}' | // Musical formatting controls.
        // Tags and reserved default-ignorables, excluding variation selectors.
        '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}'))
}

// As in service names, whitespace, Hangul fillers, blank Braille and
// variation selectors alone don't identify a field or stack token. This
// requirement never applies to a message as a whole, which can be empty.
fn has_content(text: &str) -> bool {
    text.chars().any(|c| !c.is_whitespace() && !matches!(c,
        '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
        '\u{180b}'..='\u{180d}' | '\u{180f}' |
        '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}'))
}

fn decimal_u64(value: &str) -> Option<u64> {
    // Parsing alone accepts a leading '+' and arbitrarily many leading zeros.
    const MAX_DIGITS: usize = u64::MAX.ilog10() as usize + 1;
    if value.is_empty() || value.len() > MAX_DIGITS || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

fn timestamp_millis(value: &str) -> Option<u64> {
    // Only the wall clock becomes a JavaScript Date.
    let millis = decimal_u64(value)? / 1000;
    (millis <= MAX_DATE_MS).then_some(millis)
}

// Linux pid_t is signed. User, group and audit session IDs are unsigned.
// All fit in ten decimal digits. Keep the decoded spelling for grouping.
fn source_id<E: de::Error>(value: String, max: u32) -> std::result::Result<String, E> {
    if value.len() > 10 || !decimal_u64(&value).is_some_and(|n| n <= u64::from(max)) {
        return Err(E::custom(INVALID));
    }
    Ok(value)
}

// Use the existing service read and text copy actions. Neither accepts a
// unit, journal data, filter or diagnostic from the caller.
impl Action<'static> {
    pub const READ_JOURNAL: Self = Self::ListServices;
    pub const COPY_JOURNAL: Self = Self::CopyTerminal;
}

// Kept on the same Remote as the service query, under the same lock. A
// successful empty snapshot revokes all names. Failure leaves the set intact.
#[derive(Default)]
pub(super) struct Units(HashSet<String>);

impl Units {
    fn update(&mut self, result: Result<Vec<Service>>) -> Result<Vec<Service>> {
        let rows = result?;
        let mut names = HashSet::with_capacity(rows.len());
        for row in &rows {
            // Service's fields are private. Use its desktop wire name, never
            // an extra list of allowed units supplied by the webview.
            let mut value = serde_json::to_value(row).map_err(|_| INVALID_UNIT)?;
            let serde_json::Value::String(name) = value["name"].take() else {
                return Err(INVALID_UNIT.into());
            };
            names.insert(name);
        }
        self.0 = names;
        Ok(rows)
    }

    fn request(&self, unit: &str, lines: u16) -> Result<JournalCommand> {
        if !matches!(lines, 50 | 100 | 200 | 500) {
            return Err("请选择 50、100、200 或 500 行日志".into());
        }
        // Use the exact cached spelling. The list can include backslash
        // escapes, which this stricter command alphabet deliberately excludes.
        if unit.len() > 255 { return Err(INVALID_UNIT.into()); }
        let name = self.0.get(unit).ok_or(INVALID_UNIT)?;
        if !name.starts_with(|c: char| c.is_ascii_alphanumeric()) || !name.ends_with(".service")
            || name.contains("..") || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b":._-@".contains(&b)) {
            return Err(INVALID_UNIT.into());
        }
        Ok(JournalCommand(format!(
            "env LC_ALL=C SYSTEMD_COLORS=0 journalctl --no-pager --quiet --all --output=json --output-fields=MESSAGE -n {lines} -u '{name}'"
        )))
    }
}

struct JournalCommand(String);

impl ChannelCommand for JournalCommand {
    fn command(&self) -> &str { &self.0 }
}

impl Remote {
    pub fn list_services_for_panel(&mut self) -> Result<Vec<Service>> {
        self.journal_units.update(self.list_services())
    }

    /// Desktop only. The caller must have fetched a service list on the same connection.
    /// Neither the journal IPC nor its command template is an MCP capability.
    ///
    /// ```
    /// use ops_ssh::ops_core::mcp::validate;
    /// let target = ("serverId", Some("demo"));
    /// let command = "journalctl --no-pager -n 200 -u demo.service";
    /// assert!(validate("read_journal", [target]).is_err());
    /// assert!(validate("exec_command", [target, ("command", Some(command))]).is_err());
    /// ```
    pub fn read_journal(&self, unit: &str, lines: u16) -> Result<Vec<JournalEntry>> {
        let request = self.journal_units.request(unit, lines)?;
        let (output, code) = self.run_with_reader(request, |channel| read_output(channel))?;
        parse(&output, code, lines)
    }
}

fn read_output(reader: impl std::io::Read) -> Result<String> {
    String::from_utf8(ops_core::limited_bytes(reader, MAX_OUTPUT)?).map_err(|_| INVALID.into())
}

#[derive(Debug, Serialize)]
pub struct JournalEntry {
    timestamp: u64,
    message: String,
}

impl JournalEntry {
    /// Parse one complete, local copy of `journalctl --output=json` output.
    ///
    /// This pure entry point is intended for callers that already obtained the
    /// command output. It performs the same exit-code, framing, size, metadata,
    /// timestamp and message checks as [`Remote::read_journal`]. Error strings
    /// are fixed and never include journal contents.
    pub fn parse_output(output: &str, code: i32, lines: u16) -> Result<Vec<Self>> {
        parse(output, code, lines)
    }

    /// Build an optional local summary. The desktop snapshot stays one entry
    /// per record. Limits here also apply to the original JSONL, before folding.
    /// Only recognized stack continuations may span decoded message lines.
    pub fn parse_folded_output(output: &str, code: i32, lines: u16) -> Result<Vec<JournalGroup>> {
        fold(parse_rows(output, code, lines)?)
    }
}

/// One run of identical events in input order. Each line is control-free.
/// Timestamps are milliseconds of the first and last contributing records.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalGroup {
    pub first_timestamp: u64,
    pub last_timestamp: u64,
    pub lines: Vec<String>,
    pub occurrences: usize,
}

// These fields delimit events. A missing field differs from a present one.
// Cursor and timestamp identify individual records, not the writer.
#[derive(Default, PartialEq)]
struct Source {
    machine: Option<String>,
    boot: Option<String>,
    unit: Option<String>,
    user_unit: Option<String>,
    owner_uid: Option<String>,
    audit_login_uid: Option<String>,
    audit_session: Option<String>,
    invocation: Option<String>,
    stream: Option<String>,
    pid: Option<String>,
    uid: Option<String>,
    gid: Option<String>,
    identifier: Option<String>,
    syslog_pid: Option<String>,
    priority: Option<String>,
}

struct Record {
    timestamp: u64,
    message: String,
    source: Source,
}

impl<'de> Deserialize<'de> for JournalEntry {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        // Serde type errors can quote the entire input scalar. Direct callers
        // of this public deserializer don't pass through parse_rows.
        let Record { timestamp, message, .. } = Record::deserialize(d)
            .map_err(|_| de::Error::custom(INVALID))?;
        if contains_journal_controls(&message) {
            return Err(de::Error::custom(INVALID));
        }
        Ok(Self { timestamp, message })
    }
}

// journalctl always adds metadata such as __CURSOR and _BOOT_ID. Check
// every decoded key and value, including discarded metadata, before keeping
// just the time and message. Never let a duplicate key mask a bad field.
impl<'de> Deserialize<'de> for Record {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Entry;
        impl<'de> de::Visitor<'de> for Entry {
            type Value = Record;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a journal entry")
            }

            fn visit_map<M: de::MapAccess<'de>>(self, mut map: M) -> std::result::Result<Record, M::Error> {
                let mut seen = HashSet::new();
                let (mut timestamp, mut message) = (None, None);
                let mut source = Source::default();
                while let Some(key) = map.next_key::<String>()? {
                    let value = map.next_value::<String>()?;
                    // The two projections check MESSAGE as a whole or line by line.
                    if !has_content(&key) || contains_journal_controls(&key)
                        || (key != "MESSAGE" && contains_journal_controls(&value))
                    {
                        return Err(de::Error::custom(INVALID));
                    }
                    match key.as_str() {
                        "__REALTIME_TIMESTAMP" => {
                            timestamp = Some(timestamp_millis(&value)
                                .ok_or_else(|| de::Error::custom(INVALID))?);
                        }
                        // These optional counters describe individual records.
                        // Validate before discarding them, without splitting runs.
                        "__MONOTONIC_TIMESTAMP" | "__SEQNUM" => {
                            decimal_u64(&value).ok_or_else(|| de::Error::custom(INVALID))?;
                        }
                        // The command requests MESSAGE only. If a journalctl
                        // version includes PRIORITY anyway, accept only the
                        // documented syslog range and never use it for UI
                        // level classification.
                        "PRIORITY" if !matches!(value.as_bytes(), [b'0'..=b'7']) => {
                            return Err(de::Error::custom(INVALID));
                        }
                        "PRIORITY" => source.priority = Some(value),
                        "_MACHINE_ID" => source.machine = Some(value),
                        "_BOOT_ID" => source.boot = Some(value),
                        "_SYSTEMD_UNIT" => source.unit = Some(value),
                        "_SYSTEMD_USER_UNIT" => source.user_unit = Some(value),
                        "_SYSTEMD_INVOCATION_ID" => source.invocation = Some(value),
                        "_STREAM_ID" => source.stream = Some(value),
                        // Application fields such as SYSLOG_PID remain text.
                        "_PID" => source.pid = Some(source_id(value, i32::MAX as u32)?),
                        "_UID" => source.uid = Some(source_id(value, u32::MAX)?),
                        "_GID" => source.gid = Some(source_id(value, u32::MAX)?),
                        "_SYSTEMD_OWNER_UID" => source.owner_uid = Some(source_id(value, u32::MAX)?),
                        "_AUDIT_LOGINUID" => source.audit_login_uid = Some(source_id(value, u32::MAX)?),
                        "_AUDIT_SESSION" => source.audit_session = Some(source_id(value, u32::MAX)?),
                        "SYSLOG_IDENTIFIER" => source.identifier = Some(value),
                        "SYSLOG_PID" => source.syslog_pid = Some(value),
                        "MESSAGE" => message = Some(value),
                        _ => (),
                    }
                    if !seen.insert(key) { return Err(de::Error::custom(INVALID)); }
                }
                Ok(Record {
                    timestamp: timestamp.ok_or_else(|| de::Error::custom(INVALID))?,
                    message: message.ok_or_else(|| de::Error::custom(INVALID))?,
                    source,
                })
            }
        }
        d.deserialize_map(Entry)
    }
}

fn parse(output: &str, code: i32, lines: u16) -> Result<Vec<JournalEntry>> {
    parse_rows(output, code, lines)
}

fn parse_rows<T: de::DeserializeOwned>(output: &str, code: i32, lines: u16) -> Result<Vec<T>> {
    if code != 0 {
        return Err(match code {
            127 => "远端找不到 journalctl 命令",
            126 => "远端无法执行 journalctl，请检查权限",
            124 => "读取日志超时，请稍后刷新",
            255 => "连接已断开，请重新连接",
            _ => "读取日志失败，请检查权限和 journalctl 版本",
        }.into());
    }
    if output.len() as u64 > MAX_OUTPUT { return Err("日志超过 1 MiB 限制".into()); }
    // A successful journalctl response is newline framed. A non-empty
    // response without the final LF may be a reader-truncated last object,
    // even when that object happens to end at a valid JSON boundary.
    if !output.is_empty() && !output.ends_with('\n') { return Err(INVALID.into()); }
    let mut rows = Vec::new();
    for line in output.split_terminator('\n') {
        if rows.len() >= usize::from(lines.min(500)) { return Err("日志超过请求行数".into()); }
        if line.len() > MAX_LINE { return Err("单行日志超过 16 KiB 限制".into()); }
        if contains_journal_controls(line) { return Err(INVALID.into()); }
        rows.push(serde_json::from_str(line).map_err(|_| INVALID)?);
    }
    Ok(rows)
}

// Treat indented text as a frame only after a recognizable header. In
// particular, a tail fetched with -n can start in the middle of a trace.
#[derive(Clone, Copy)]
enum Stack {
    None,
    Exception,
    AtFrame,
    Elided,
    Traceback,
    FileFrame,
    SourceLine,
}

fn qualified_name(text: &str) -> bool {
    text.split('.').all(|part| {
        has_content(part) && part.starts_with(|c: char| c.is_alphabetic() || c == '_' || c == '$')
            && part.chars().all(|c| c.is_alphanumeric() || matches!(c, '_' | '$'))
    })
}

fn exception(text: &str) -> bool {
    let name = text.split(':').next().unwrap_or_default();
    (name.ends_with("Error") || name.ends_with("Exception")) && qualified_name(name)
}

// Check the inside of one outer pair. An early ')' would let an unrelated
// expression consume the final delimiter. In paths, quotes and collection
// delimiters are literal. In Python, check nesting order without recursion.
fn balanced_delimiters(text: &str, python: bool) -> bool {
    let mut expected = Vec::new();
    let mut quote = None;
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if let Some(end) = quote {
            if c == '\\' {
                chars.next();
            } else if c == end {
                quote = None;
            }
            continue;
        }
        match c {
            '"' | '\'' if python => quote = Some(c),
            '(' => expected.push(')'),
            '[' if python => expected.push(']'),
            '{' if python => expected.push('}'),
            ')' | ']' | '}' if python || c == ')' => {
                if expected.pop() != Some(c) { return false; }
            }
            _ => (),
        }
    }
    expected.is_empty() && quote.is_none()
}

fn at_frame(frame: &str) -> bool {
    // Java and JS name(location) or a bare JS file:line:column. A clock
    // time or parenthesized prose after "at" isn't a source location.
    let (location, named) = if let Some((name, rest)) = frame.split_once('(') {
        let Some(location) = rest.strip_suffix(')') else { return false };
        let name = name.trim_end_matches(' ');
        if !has_content(name) || name.contains(char::is_whitespace) || name.contains(')')
            || !balanced_delimiters(location, false)
        {
            return false;
        }
        if matches!(location, "Native Method" | "Unknown Source") {
            return true;
        }
        (location, true)
    } else {
        if frame.contains(char::is_whitespace) || frame.contains(')') { return false; }
        (frame, false)
    };
    // Count separators from the right, after the last path separator. This
    // preserves drive letters and URL schemes even when the column is absent.
    let Some((prefix, last)) = location.rsplit_once(':') else { return false };
    if decimal_u64(last).is_none() { return false; }
    match prefix.rsplit_once(':') {
        Some((file, line)) if !line.contains(['/', '\\']) => {
            // Don't absorb a third position into the filename, even if it
            // overflows or has a sign. Keep paths such as node:events intact.
            if let Some((_, extra)) = file.rsplit_once(':') {
                if extra.trim_start_matches(['+', '-']).bytes().all(|b| b.is_ascii_digit()) {
                    return false;
                }
            }
            // Don't treat a bare time such as 12:30:45 as a stack location.
            has_content(file) && (named || !file.bytes().all(|b| b.is_ascii_digit()))
                && decimal_u64(line).is_some()
        }
        _ => named && has_content(prefix),
    }
}

fn python_call(line: &str) -> bool {
    let Some(code) = line.strip_prefix("    ") else { return false };
    let call = code.strip_prefix("raise ").unwrap_or(code);
    let Some((name, args)) = call.split_once('(') else { return false };
    qualified_name(name) && args.strip_suffix(')').is_some_and(|s| balanced_delimiters(s, true))
}

impl Stack {
    fn start(head: &str) -> Self {
        let head = head.trim_start_matches(' ');
        let thread_exception = head.strip_prefix("Exception in thread \"")
            .and_then(|rest| rest.split_once("\" "))
            .is_some_and(|(_, cause)| has_content(cause));
        if head == "Traceback (most recent call last):" {
            Self::Traceback
        } else if exception(head) || thread_exception
            || matches!(head.split([' ', ':']).next(), Some("ERROR" | "[ERROR]"))
        {
            Self::Exception
        } else {
            Self::None
        }
    }

    fn continuation(self, line: &str) -> Option<Self> {
        let trimmed = line.trim_start_matches(' ');
        match self {
            Self::Exception | Self::AtFrame if line.starts_with(' ') => {
                if trimmed.strip_prefix("at ").is_some_and(at_frame) {
                    return Some(Self::AtFrame);
                }
                let omitted = trimmed.strip_prefix("... ").and_then(|s| s.strip_suffix(" more"));
                if matches!(self, Self::AtFrame) && omitted.and_then(decimal_u64).is_some() {
                    // Shared frames end this list. Only a new cause can follow.
                    return Some(Self::Elided);
                }
            }
            Self::AtFrame | Self::Elided if line.strip_prefix("Caused by: ").is_some_and(exception) => {
                return Some(Self::Exception);
            }
            Self::FileFrame if python_call(line) => return Some(Self::SourceLine),
            Self::Traceback | Self::FileFrame | Self::SourceLine => {
                if let Some(file) = line.strip_prefix("  File \"") {
                    let (path, location) = file.split_once("\", line ")?;
                    let number = match location.split_once(", in ") {
                        Some((_, context)) if !has_content(context) => return None,
                        Some((n, _)) => n,
                        None => location,
                    };
                    if has_content(path) && decimal_u64(number).is_some() {
                        return Some(Self::FileFrame);
                    }
                } else if !matches!(self, Self::Traceback) && exception(line) {
                    return Some(Self::None);
                }
            }
            _ => (),
        }
        None
    }
}

fn fold(records: Vec<Record>) -> Result<Vec<JournalGroup>> {
    let mut events: Vec<(Source, JournalGroup)> = Vec::new();
    let mut stack = Stack::None;
    for Record { timestamp, message, source } in records {
        // lines() consumes LF and CRLF but leaves a lone CR for validation.
        // Reject a trailing separator explicitly so no empty suffix disappears.
        if message.ends_with('\n') {
            return Err(INVALID.into());
        }
        let mut lines = message.lines();
        let first = lines.next().unwrap_or_default();
        if contains_journal_controls(first) {
            return Err(INVALID.into());
        }
        let next = events.last().filter(|(prev, _)| *prev == source)
            .and_then(|_| stack.continuation(first));
        if let Some(next) = next {
            stack = next;
        } else {
            stack = Stack::start(first);
            events.push((source, JournalGroup {
                first_timestamp: timestamp,
                last_timestamp: timestamp,
                lines: Vec::new(),
                occurrences: 1,
            }));
        }
        let group = &mut events.last_mut().unwrap().1;
        group.last_timestamp = timestamp;
        group.lines.push(first.to_owned());
        for line in lines {
            if contains_journal_controls(line) {
                return Err(INVALID.into());
            }
            stack = stack.continuation(line).ok_or(INVALID)?;
            group.lines.push(line.to_owned());
        }
    }
    // Compare complete events so recursive frames retain their multiplicity.
    events.dedup_by(|(source, event), (prev_source, prev)| {
        if source != prev_source || event.lines != prev.lines {
            return false;
        }
        prev.last_timestamp = event.last_timestamp;
        prev.occurrences += 1;
        true
    });
    Ok(events.into_iter().map(|(_, group)| group).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn services(names: &[&str]) -> Vec<Service> {
        names.iter().map(|name| serde_json::from_value(json!({
            "unit":name, "load":"loaded", "active":"active","sub":"running",
            "description":"not-a-unit.service"
        })).unwrap()).collect()
    }

    fn units(names: &[&str]) -> Units {
        let mut units = Units::default();
        units.update(Ok(services(names))).unwrap();
        units
    }

    fn row(message: &str) -> String {
        json!({"__REALTIME_TIMESTAMP":"1767225600123456", "__CURSOR":"fake", "_BOOT_ID":"demo",
               "__MONOTONIC_TIMESTAMP":"234", "MESSAGE":message}).to_string() + "\n"
    }

    #[test]
    fn template_accepts_only_exact_listed_names_and_four_limits() {
        let name = "App-v1.3_test@user:1.service";
        let first = units(&[name]);
        let second = units(&["other.service"]);
        for lines in [50, 100, 200, 500] {
            assert_eq!(first.request(name, lines).unwrap().command(), format!(
                "env LC_ALL=C SYSTEMD_COLORS=0 journalctl --no-pager --quiet --all --output=json --output-fields=MESSAGE -n {lines} -u 'App-v1.3_test@user:1.service'"));
        }
        for lines in [0, 1, 49, 51, 99, 101, 199, 201, 499, 501, u16::MAX] {
            assert!(first.request(name, lines).is_err());
        }
        for missing in ["not-a-unit.service", "other.service", &name.to_lowercase()] {
            assert!(first.request(missing, 200).is_err());
        }
        for other in [Units::default(), second, units(&[])] {
            assert!(other.request(name, 200).is_err());
        }
        let max = "a".repeat(247) + ".service";
        assert!(units(&[&max]).request(&max, 500).is_ok());
    }

    #[test]
    fn only_a_successful_list_replaces_the_allowed_units() {
        let mut current = units(&["before.service"]);
        assert!(current.update(Err("fixture failure".into())).is_err());
        assert!(current.request("before.service", 200).is_ok());
        let rows = current.update(Ok(services(&["after.service"]))).unwrap();
        assert_eq!(json!(rows)[0]["name"], "after.service");
        assert!(current.request("before.service", 200).is_err());
        assert!(current.request("after.service", 200).is_ok());
        current.update(Ok(vec![])).unwrap();
        assert!(current.request("after.service", 200).is_err());
    }

    #[test]
    fn even_listed_names_cannot_inject_arguments_paths_or_shell_syntax() {
        for bad in [
            "", ".service", "a", "a.SERVICE", "a.socket", "--help.service", "-u.service",
            "a b.service", "a\tb.service", "a\nb.service", "a\rb.service", "a\0.service",
            " x.service", "x.service ", "a'bc.service", "a\".service", "a;id.service",
            "x&&id.service", "x|id.service", "x>f.service", "x<f.service", "x$(id).service",
            "a$HOME.service", "a*.service", "a?.service", "a[b].service", "../x.service",
            "a..b.service", "a/b.service", r"a\..\b.service", r"a\x2d.service", "a#.service",
            "a%.service", "a=1.service", "a\u{202e}.service", "服务.service", "a\x60id\x60.service",
            &("a".repeat(248) + ".service"), "a$IFS.service", "one.service;id;two.service",
        ] {
            assert_eq!(units(&[bad]).request(bad, 50).err().unwrap(), INVALID_UNIT);
        }
    }

    #[test]
    fn journal_commands_and_tools_stay_out_of_mcp() {
        let id = ("serverId", Some("demo"));
        for tool in ["read_journal", "audit_journal_copy", "journalctl"] {
            assert!(ops_core::mcp::validate(tool, []).is_err());
            assert!(ops_core::mcp::validate(tool, [id]).is_err());
        }
        for lines in [50, 100, 200, 500] {
            let request = units(&["demo.service"]).request("demo.service", lines).unwrap();
            for command in [request.command(), "journalctl --no-pager -n 200 -u demo.service", "journalctl"] {
                assert!(ops_core::allowed_command(command).is_err());
                assert!(ops_core::mcp::validate("exec_command", [id, ("command", Some(command))]).is_err());
            }
        }
    }

    #[test]
    fn desktop_and_denied_mcp_audit_records_exclude_journal_data() {
        use crate::{audit::Target, Profile, Store};
        let dir = tempfile::tempdir().unwrap();
        let log = Store(dir.path().into()).audit();
        let profile: Profile = serde_json::from_value(json!({
            "id":"demo-id","name":"演示","host":"demo.invalid","port":22,
            "username":"fixture","auth":"password"
        })).unwrap();
        for (known, success) in [(true, true), (true, false), (false, false)] {
            let target = if known { Target::from(&profile) } else { Target::default() };
            for (action, category, name, summary) in [
                (Action::READ_JOURNAL, "services", "listServices", "读取 systemd 服务状态"),
                (Action::COPY_JOURNAL, "terminal", "copyTerminal", "复制终端文本"),
            ] {
                log.record(&target, action, success);
                let mut event = json!(log.read().unwrap().events[0]);
                event.as_object_mut().unwrap().remove("timestamp");
                assert_eq!(event, json!({
                    "source":"desktop","processId":std::process::id(),"category":category,
                    "action":name,"summary":summary,"success":success,
                    "serverName":known.then_some("演示"),"serverId":known.then_some("demo-id"),
                }));
            }
        }
        let request = units(&["private.service"]).request("private.service", 100).unwrap();
        log.record(&Target::from(&profile), Action::Mcp {
            tool:"exec_command", command:Some(request.command()), duration:Default::default(),
        }, false);
        let audit = log.read().unwrap();
        assert_eq!(audit.events.len(), 7);
        assert_eq!(audit.events[0].command, None);
        let raw = std::fs::read_to_string(audit.path).unwrap();
        assert!(!raw.contains("journalctl") && !raw.contains("private.service"));
    }

    #[test]
    fn projects_only_time_and_message_keeps_order_whitespace_and_duplicates() {
        let text = "  警告 <b>permission denied</b>  ";
        let rows = parse(&(row(text) + &row(text) + &row("")), 0, 50).unwrap();
        assert_eq!(json!(rows), json!([
            {"timestamp":1767225600123u64, "message":text},
            {"timestamp":1767225600123u64, "message":text},
            {"timestamp":1767225600123u64, "message":""}
        ]));
    }

    #[test]
    fn successful_nonempty_output_must_have_a_final_lf() {
        let complete = row("complete");
        assert_eq!(parse(&complete, 0, 50).unwrap().len(), 1);
        assert_eq!(parse(complete.trim_end_matches('\n'), 0, 50).unwrap_err(), INVALID);
        assert_eq!(parse(&complete[..complete.len() - 3], 0, 50).unwrap_err(), INVALID);
    }

    #[test]
    fn priority_is_validated_but_never_projected_as_a_level() {
        for priority in ["0", "3", "7"] {
            let data = row("INFO ready").replace("\"MESSAGE\":\"INFO ready\"", &format!(
                "\"PRIORITY\":\"{priority}\",\"MESSAGE\":\"INFO ready\""));
            assert_eq!(parse(&data, 0, 50).unwrap().len(), 1);
        }
        for priority in ["", "8", "09", "-1", "warn"] {
            let data = row("INFO ready").replace("\"MESSAGE\":\"INFO ready\"", &format!(
                "\"PRIORITY\":\"{priority}\",\"MESSAGE\":\"INFO ready\""));
            assert_eq!(parse(&data, 0, 50).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn ordinary_unicode_survives_but_invisible_format_characters_do_not() {
        assert!(parse(&row("中文 🛠️ e\u{301}"), 0, 50).is_ok());
        for control in ['\u{0000}', '\u{0009}', '\u{000b}', '\u{001b}', '\u{007f}',
                        '\u{0085}', '\u{2028}', '\u{202e}', '\u{200b}', '\u{2060}', '\u{feff}'] {
            assert_eq!(parse(&row(&format!("bad{control}")), 0, 50).unwrap_err(), INVALID);
            let escaped = format!("\\u{:04x}", u32::from(control));
            let data = row("ok").replace("\"MESSAGE\":\"ok\"", &format!("\"MESSAGE\":\"bad{escaped}\""));
            assert_eq!(parse(&data, 0, 50).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn only_successful_empty_stdout_is_zero_entries() {
        assert!(parse("", 0, 50).unwrap().is_empty());
        for code in [1, 124, 126, 127, 255, -1] {
            let expected = parse("", code, 50).unwrap_err();
            for data in ["private remote diagnostic", &row("do not return")] {
                assert_eq!(parse(data, code, 50).unwrap_err(), expected);
            }
        }
    }

    #[test]
    fn rejects_bad_or_duplicate_fields_and_mixed_diagnostics_atomically() {
        let good = row("good");
        // Supply the final LF so the field checks run past the framing check.
        for bad in [
            "", " ", "-- No entries --", "permission denied", "{", "[]", "null", "{}",
            r#"["123","abc"]"#, r#"{"MESSAGE":"abc"}"#, r#"{"__REALTIME_TIMESTAMP":"1"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":null}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":[97,98]}"#,
            r#"{"__REALTIME_TIMESTAMP":1,"MESSAGE":"abc"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":"bad","MESSAGE":"abc"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","__REALTIME_TIMESTAMP":"2","MESSAGE":"abc"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":"abc","_BOOT_ID":"b","_BOOT_ID":"b"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":"abc","extra":{"nested":true}}"#,
        ] {
            assert_eq!(parse(&format!("{good}{bad}\n"), 0, 50).unwrap_err(), INVALID);
        }
        for time in ["", "-1", "+1", "1.0", " 1", "8640000000000001000", "18446744073709551616"] {
            let data = json!({"__REALTIME_TIMESTAMP":time,"MESSAGE":"abc"});
            assert_eq!(parse(&format!("{good}{data}\n"), 0, 50).unwrap_err(), INVALID);
        }
    }

    #[test]
    fn reader_rejects_a_tail_cut_inside_utf8_before_parsing() {
        let data = row("complete") + &row("末行🛠");
        for (start, c) in data.char_indices().filter(|(_, c)| !c.is_ascii()) {
            for cut in start + 1..start + c.len_utf8() {
                assert_eq!(read_output(&data.as_bytes()[..cut]).unwrap_err(), INVALID);
            }
        }
    }

    #[test]
    fn interrupted_read_retries_inside_utf8_and_at_the_output_limit() {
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

        assert!(read_output(InterruptOnce(true)).unwrap().is_empty());
        let data = row("🛠");
        let (left, right) = data.as_bytes().split_at(data.find('🛠').unwrap() + 2);
        assert_eq!(read_output(left.chain(InterruptOnce(true)).chain(right)).unwrap(), data);

        let full = row(&"x".repeat(MAX_LINE - row("").len())).repeat(64);
        assert_eq!(full.len(), MAX_OUTPUT as usize);
        let interrupted = || full.as_bytes().chain(InterruptOnce(true));
        assert_eq!(read_output(interrupted()).unwrap().len(), full.len());
        assert_eq!(read_output(interrupted().chain(&b"\n"[..])).unwrap_err(), "输出超过 1024 KiB 限制");
    }

    #[test]
    fn reader_needs_clean_eof_even_after_the_last_permitted_lf() {
        use std::io::{self, ErrorKind, Read};

        struct FailedRead(ErrorKind);
        impl Read for FailedRead {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::new(self.0, "fixture diagnostic"))
            }
        }

        let line = row(&"x".repeat(MAX_LINE - row("").len()));
        let full = line.repeat(64);
        assert_eq!(full.len(), MAX_OUTPUT as usize);
        for prefix in ["", &line, &full] {
            for (kind, expected) in [
                (ErrorKind::TimedOut, "读取命令结果超时，请稍后重试"),
                (ErrorKind::UnexpectedEof, "读取命令结果失败，SSH 连接可能已断开"),
            ] {
                let reader = prefix.as_bytes().chain(FailedRead(kind));
                assert_eq!(read_output(reader).unwrap_err(), expected);
            }
        }
    }

    #[test]
    fn byte_limit_inside_utf8_distinguishes_a_cut_stream_from_excess_bytes() {
        let limit = MAX_OUTPUT as usize;
        let bytes = (" ".repeat(limit - 2) + "💡\n").into_bytes();
        assert_eq!(read_output(&bytes[..limit]).unwrap_err(), INVALID);
        let mut reader = &bytes[..];
        assert_eq!(read_output(&mut reader).unwrap_err(), "输出超过 1024 KiB 限制");
        assert_eq!(reader, &bytes[limit + 1..]);
    }

    #[test]
    fn rejects_invalid_utf8_raw_controls_and_json_escaped_controls_everywhere() {
        let mut bytes = row("ok").into_bytes();
        bytes.extend_from_slice(b"\xff\n");
        assert_eq!(read_output(&bytes[..]).unwrap_err(), INVALID);
        for c in ['\0','\u{1b}','\r','\t','\n','\u{7f}','\u{85}','\u{061c}','\u{200e}','\u{200f}',
                  '\u{2028}','\u{2029}','\u{202a}','\u{202d}','\u{202e}','\u{2066}','\u{2069}'] {
            let escaped = format!("\\u{:04x}", u32::from(c));
            for field in ["MESSAGE", "demo", "fake", "_BOOT_ID"] {
                let data = row("ok") + &row("demo").replace(field, &escaped);
                assert_eq!(parse(&data, 0, 50).unwrap_err(), INVALID);
            }
            assert_eq!(parse(&row(&format!("test{c}")), 0, 50).unwrap_err(), INVALID);
        }
        for raw in [row("ok").replace('\n', "\r\n"), "\t".to_owned() + &row("ok")] {
            assert!(parse(&raw, 0, 50).is_err());
        }
    }

    #[test]
    fn row_limit_is_the_requested_size_with_a_hard_ceiling() {
        for count in [50, 100, 200, 500, 501] {
            let limit = count.min(500) as usize;
            let data = row("ok").repeat(limit);
            assert_eq!(parse(&data, 0, count).unwrap().len(), limit);
            assert!(parse(&(data + &row("extra")), 0, count).unwrap_err().contains("行数"));
        }
    }

    #[test]
    fn line_and_batch_limits_measure_utf8_bytes_and_reader_stops_at_one_extra_byte() {
        let exact = "x".repeat(MAX_LINE - row("文").len() + 1) + "文";
        assert_eq!(row(&exact).len(), MAX_LINE + 1);
        assert!(parse(&row(&exact), 0, 50).is_ok());
        assert!(parse(&row(&(exact + "x")), 0, 50).unwrap_err().contains("16 KiB"));
        let data = row(&"x".repeat(MAX_LINE - row("").len())).repeat(64);
        assert_eq!(data.len(), MAX_OUTPUT as usize);
        assert_eq!(parse(&read_output(data.as_bytes()).unwrap(), 0, 100).unwrap().len(), 64);
        assert!(parse(&(data.clone() + " "), 0, 100).unwrap_err().contains("MiB"));
        let oversized = data + "12";
        let mut reader = oversized.as_bytes();
        assert!(read_output(&mut reader).unwrap_err().contains("KiB"));
        assert_eq!(reader, b"2");
    }
}

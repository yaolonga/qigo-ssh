//! Read the selected system service's journal on its desktop command connection.
use crate::{audit::Action, contains_text_controls, ChannelCommand, Remote, Result, Service};
use serde::{de, Deserialize, Serialize};
use std::collections::HashSet;

const MAX_OUTPUT: u64 = 1024 * 1024;
const MAX_LINE: usize = 16 * 1024;
const INVALID: &str = "日志格式异常或含控制字符，未更新";
const INVALID_UNIT: &str = "服务名不受支持或已不在列表中，请刷新服务列表";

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

// journalctl always adds metadata such as __CURSOR and _BOOT_ID. Check
// every decoded key and value, including discarded metadata, before keeping
// just the time and message. Never let a duplicate key mask a bad field.
impl<'de> Deserialize<'de> for JournalEntry {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Entry;
        impl<'de> de::Visitor<'de> for Entry {
            type Value = JournalEntry;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a journal entry")
            }

            fn visit_map<M: de::MapAccess<'de>>(self, mut map: M) -> std::result::Result<JournalEntry, M::Error> {
                let mut seen = HashSet::new();
                let (mut timestamp, mut message) = (None, None);
                while let Some(key) = map.next_key::<String>()? {
                    let value = map.next_value::<String>()?;
                    if contains_text_controls(&key) || contains_text_controls(&value) {
                        return Err(de::Error::custom(INVALID));
                    }
                    match key.as_str() {
                        "__REALTIME_TIMESTAMP" => {
                            if !value.bytes().all(|b| b.is_ascii_digit()) {
                                return Err(de::Error::custom(INVALID));
                            }
                            // Microseconds since the epoch to JavaScript Date milliseconds.
                            timestamp = value.parse::<u64>().ok().map(|us| us / 1000)
                                .filter(|ms| *ms <= 8_640_000_000_000_000);
                        }
                        "MESSAGE" => message = Some(value),
                        _ => (),
                    }
                    if !seen.insert(key) { return Err(de::Error::custom(INVALID)); }
                }
                Ok(JournalEntry {
                    timestamp: timestamp.ok_or_else(|| de::Error::custom(INVALID))?,
                    message: message.ok_or_else(|| de::Error::custom(INVALID))?,
                })
            }
        }
        d.deserialize_map(Entry)
    }
}

fn parse(output: &str, code: i32, lines: u16) -> Result<Vec<JournalEntry>> {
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
    let mut rows = Vec::new();
    for line in output.split_terminator('\n') {
        if rows.len() >= usize::from(lines.min(500)) { return Err("日志超过请求行数".into()); }
        if line.len() > MAX_LINE { return Err("单行日志超过 16 KiB 限制".into()); }
        if contains_text_controls(line) { return Err(INVALID.into()); }
        rows.push(serde_json::from_str(line).map_err(|_| INVALID)?);
    }
    Ok(rows)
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
        let rows = parse(&(row(text) + &row(text) + row("").trim_end()), 0, 50).unwrap();
        assert_eq!(json!(rows), json!([
            {"timestamp":1767225600123u64, "message":text},
            {"timestamp":1767225600123u64, "message":text},
            {"timestamp":1767225600123u64, "message":""}
        ]));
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
        for bad in [
            "\n", " ", "-- No entries --", "permission denied\n", "{", "[]", "null", "{}",
            r#"["123","abc"]"#, r#"{"MESSAGE":"abc"}"#, r#"{"__REALTIME_TIMESTAMP":"1"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":null}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":[97,98]}"#,
            r#"{"__REALTIME_TIMESTAMP":1,"MESSAGE":"abc"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":"bad","MESSAGE":"abc"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","__REALTIME_TIMESTAMP":"2","MESSAGE":"abc"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":"abc","_BOOT_ID":"b","_BOOT_ID":"b"}"#,
            r#"{"__REALTIME_TIMESTAMP":"1","MESSAGE":"abc","extra":{"nested":true}}"#,
        ] {
            assert_eq!(parse(&(good.clone() + bad), 0, 50).unwrap_err(), INVALID);
        }
        for time in ["", "-1", "+1", "1.0", " 1", "8640000000000001000", "18446744073709551616"] {
            let data = json!({"__REALTIME_TIMESTAMP":time,"MESSAGE":"abc"});
            assert!(parse(&(good.clone() + &data.to_string()), 0, 50).is_err());
        }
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

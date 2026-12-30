//! Desktop only. The shared command runner accepts static literals, never a
//! unit name, a filter or an option supplied by the caller.
use crate::{Remote, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const COLLECT: &str = "env LC_ALL=C SYSTEMD_COLORS=0 systemctl list-units --type=service --all --output=json --full --no-pager --no-ask-password";
const MAX_LINES: usize = 4096;
const MAX_UNITS: usize = 2048;
const INVALID: &str = "服务列表格式异常，请确认远端 systemctl 支持 list-units 的 JSON 输出";
const DENIED: &str = "没有权限读取 systemd 服务状态";
const TIMEOUT: &str = "读取 systemd 服务状态超时，请稍后重试";
const DISCONNECTED: &str = "连接已断开，请重新连接";

#[derive(Debug, Deserialize, Serialize)]
pub struct Service {
    #[serde(rename(deserialize = "unit"))]
    name: String,
    // Require named JSON fields. A plain derived struct would also accept
    // positional arrays, silently assigning values in declaration order.
    #[serde(flatten)]
    status: UnitStatus,
    description: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct UnitStatus {
    load: String,
    active: String,
    sub: String,
}

impl Remote {
    pub fn list_services(&self) -> Result<Vec<Service>> {
        let (output, code) = self.run(COLLECT)?;
        parse(&output, code)
    }
}

// Only classify diagnostics after a failed command. A description may itself
// contain words like "permission denied". Never return the remote diagnostic.
fn failure(output: &str, code: i32) -> &'static str {
    let text = output.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| text.contains(word));
    if code == 127 || has(&["systemctl: command not found", "systemctl: not found"]) {
        "远端找不到 systemctl 命令，请检查系统和命令路径"
    } else if code == 126 || has(&["permission denied", "access denied", "not authorized",
                                 "authentication is required", "operation not permitted"]) {
        DENIED
    } else if code == 124 || has(&["timed out", "timeout"]) {
        TIMEOUT
    } else if has(&["not been booted with systemd", "not running systemd", "failed to connect to bus",
                    "failed to get d-bus connection", "failed to connect to system scope bus"]) {
        "远端未使用 systemd 或无法连接系统总线"
    } else if code == 255 || has(&["connection reset", "connection closed", "broken pipe"]) {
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

fn valid(unit: &Service) -> bool {
    unit.name.len() <= 255 && unit.name.len() > ".service".len() && unit.name.ends_with(".service") &&
        unit.name.bytes().all(|b| b.is_ascii_alphanumeric() || b":._-@\\".contains(&b)) &&
        valid_state(&unit.status.load) && valid_state(&unit.status.active) && valid_state(&unit.status.sub) &&
        unit.description.len() <= 2048 && !crate::contains_text_controls(&unit.description)
}

// Fail the entire snapshot: dropping one malformed unit could hide a failure.
// The reader already bounds network input. Bound lines and records separately
// since systemctl can serialize the entire array on a single line.
fn parse(output: &str, code: i32) -> Result<Vec<Service>> {
    if output.len() > ops_core::MAX_OUTPUT as usize { return Err("服务列表超过 256 KiB 限制".into()); }
    if output.lines().count() > MAX_LINES { return Err("服务列表超过 4096 行限制".into()); }
    if code != 0 { return Err(failure(output, code).into()); }
    if output.trim().is_empty() { return Err("远端未返回服务列表，请检查 systemctl 或连接状态".into()); }
    let units: Vec<Service> = serde_json::from_str(output).map_err(|_| INVALID)?;
    if units.len() > MAX_UNITS { return Err("服务列表超过 2048 项限制".into()); }
    let mut names = HashSet::new();
    if units.iter().any(|unit| !valid(unit) || !names.insert(&unit.name)) {
        return Err("服务字段异常、重复或过长，未更新服务列表".into());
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
    fn only_selected_fields_reach_the_desktop() {
        let units = parse(&json!([sample()]).to_string(), 0).unwrap();
        assert_eq!(json!(units), json!([{"name":"demo@blue.service","load":"loaded","active":"active",
            "sub":"running","description":"示例 Web  <b>permission denied</b>"}]));
        assert!(ops_core::allowed_command(COLLECT).is_err());
        assert!(ops_core::allowed_command("systemctl list-units").is_err());
    }

    #[test]
    fn failed_inactive_and_exited_are_distinct() {
        let units = parse(r#"[
            {"unit":"broken.service","load":"error","active":"failed","sub":"failed","description":""},
            {"unit":"off.service","load":"masked","active":"inactive","sub":"dead","description":"未启动"},
            {"unit":"one\\x2dshot.service","load":"loaded","active":"active","sub":"exited","description":"一次性"}
        ]"#, 0).unwrap();
        assert_eq!(units[0].status.active, "failed");
        assert_eq!(units[1].status.load, "masked");
        assert_eq!(units[1].status.sub, "dead");
        assert_eq!(units[2].status.sub, "exited");
    }

    #[test]
    fn empty_array_is_valid_but_missing_output_is_not() {
        assert!(parse("[]\n", 0).unwrap().is_empty());
        for text in ["", " \n"] { assert!(parse(text, 0).unwrap_err().contains("未返回")); }
    }

    #[test]
    fn bad_row_or_duplicate_rejects_the_whole_snapshot() {
        for text in ["x.service loaded active running example", "[\n{", "{}", "[null]", "[{\"unit\":1}]",
                     r#"[["x.service","loaded","active","running","wrong format"]]"#] {
            assert_eq!(parse(text, 0).unwrap_err(), INVALID);
        }
        for (key, value) in [("unit", "x.socket"), ("unit", ".service"), ("unit", "bad name.service"),
            ("active", ""), ("load", "not loaded"), ("sub", "a\tb"), ("description", "b\nc"),
            ("description", "bad\u{202e}"), ("description", "\x1b[2J")] {
            let mut bad = sample();
            bad["unit"] = json!("other.service");
            bad[key] = json!(value);
            assert!(parse(&json!([sample(),bad]).to_string(), 0).is_err(), "{key}");
        }
        assert!(parse(&json!([sample(),sample()]).to_string(), 0).is_err());
    }

    #[test]
    fn field_limits_count_utf8_bytes() {
        for (key, limit, suffix) in [("unit",255,".service"),("active",64,""),("load",64,""),
                                      ("sub",64,""),("description",2048,"文")] {
            let mut row = sample();
            row[key] = json!("a".repeat(limit - suffix.len()) + suffix);
            assert!(parse(&json!([row]).to_string(), 0).is_ok());
            row[key] = json!("a".repeat(limit - suffix.len() + 1) + suffix);
            assert!(parse(&json!([row]).to_string(), 0).is_err());
        }
    }

    #[test]
    fn byte_line_and_compact_array_limits_are_independent() {
        let max = " ".repeat(ops_core::MAX_OUTPUT as usize - 2) + "[]";
        assert!(parse(&max, 0).is_ok());
        assert!(parse(&(max + " "), 0).unwrap_err().contains("KiB"));
        assert!(parse(&("\n".repeat(MAX_LINES) + "[]"), 0).unwrap_err().contains("行"));
        let rows: Vec<_> = (0..=MAX_UNITS).map(|i| json!({
            "unit":format!("{i}.service"),"load":"loaded","active":"active","sub":"running","description":""
        })).collect();
        assert!(parse(&json!(&rows[..MAX_UNITS]).to_string(), 0).is_ok());
        assert!(parse(&json!(rows).to_string(), 0).unwrap_err().contains("2048 项"));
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
            let error = parse(&format!("{message}\nfixture-only.service"), code).unwrap_err();
            assert!(error.contains(expected) && !error.contains("fixture"), "{error}");
        }
    }
}

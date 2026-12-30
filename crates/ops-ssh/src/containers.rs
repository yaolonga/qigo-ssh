//! Only the selected fields cross SSH. Use the target's local socket even if
//! its default Docker context points elsewhere. A successful empty docker ps
//! emits no rows, so require a final marker as well as the SSH exit status.
use crate::{contains_text_controls, Remote, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const COLLECT: &str = r#"env LC_ALL=C docker --host=unix:///var/run/docker.sock ps --all --format '{"id":{{json .ID}},"name":{{json .Names}},"image":{{json .Image}},"state":{{json .State}},"status":{{json .Status}},"createdAt":{{json .CreatedAt}},"ports":{{json .Ports}}}' && printf 'HARBOR_DOCKER_END\n'"#;
const END: &str = "HARBOR_DOCKER_END\n";
const MAX_OUTPUT: u64 = 512 * 1024;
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

impl Remote {
    pub fn list_containers(&self) -> Result<Vec<Container>> {
        let (output, code) = self.run_with_reader(COLLECT, |channel| read_output(channel))?;
        parse(&output, code)
    }
}

fn read_output(reader: impl std::io::Read) -> Result<String> {
    String::from_utf8(ops_core::limited_bytes(reader, MAX_OUTPUT)?).map_err(|_| INVALID.into())
}

// Only inspect diagnostics on failure. Never echo daemon addresses, image
// references, or any other part of the merged stream in a user-facing error.
fn failure(output: &str, code: i32) -> &'static str {
    let text = output.to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| text.contains(word));
    if code == 127 || has(&["docker: command not found", "docker: not found"]) {
        "远端找不到 docker 命令，请检查安装和命令路径"
    } else if code == 126 || has(&["permission denied", "access denied", "operation not permitted",
                                  "authorization denied", "not authorized", "forbidden"]) {
        "没有权限读取 Docker 容器，请检查当前用户的套接字访问权限"
    } else if code == 124 || has(&["timed out", "timeout", "deadline exceeded"]) {
        "读取 Docker 容器状态超时，请稍后手动刷新"
    } else if has(&["cannot connect to the docker daemon", "is the docker daemon running",
                    "connection refused", "docker.sock: no such file", "docker.sock: connect: no such file",
                    "failed to connect to the docker"]) {
        "无法连接远端 Docker 守护进程，请检查服务是否运行及默认套接字是否可用"
    } else if has(&["template parsing error", "can't evaluate field", "unknown flag", "template:"]) {
        INVALID
    } else if code == 255 || has(&["connection closed", "broken pipe", "connection reset"]) {
        "连接已断开，请重新连接"
    } else {
        "读取 Docker 容器状态失败，请检查远端 Docker 服务、版本和访问权限"
    }
}

// Docker renders CreatedAt as "YYYY-MM-DD HH:MM:SS ±HHMM ZONE".
// Validate the numeric part and keep the remote zone text for display.
fn valid_created_at(value: &str) -> bool {
    let Some((stamp, zone)) = value.split_at_checked(25) else { return false; };
    if !zone.is_empty() && (!zone.starts_with(' ') || zone.trim().is_empty()) { return false; }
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

fn parse_row(line: &str) -> Result<Container> {
    // Serde also accepts positional arrays for structs. Require an object,
    // and check both the wire text and the decoded strings for controls.
    if !line.starts_with('{') || contains_text_controls(line) { return Err(INVALID.into()); }
    let fields: Fields = serde_json::from_str(line).map_err(|_| INVALID)?;
    let text = |s: &str, limit| s.len() <= limit && !s.trim().is_empty() && !contains_text_controls(s);
    if fields.id.len() != 12 || !fields.id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) ||
        fields.name.len() > 255 || !fields.name.starts_with(|c: char| c.is_ascii_alphanumeric()) ||
        !fields.name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) ||
        !text(&fields.image, 512) || fields.image.contains(char::is_whitespace) ||
        !text(&fields.status, 256) || !text(&fields.created_at, 64) || !valid_created_at(&fields.created_at) ||
        (!fields.ports.is_empty() && !text(&fields.ports, 2048)) {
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
                                     ("createdAt",64,""), ("ports",2048,"文")] {
            let mut row = fixture(2);
            let prefix = if key == "createdAt" { "2026-12-24 14:30:00 +0000 " } else { "" };
            let value = prefix.to_owned() + &"x".repeat(limit - prefix.len() - suffix.len()) + suffix;
            row[key] = json!(value);
            assert!(parse(&format!("{row}\n{END}"), 0).is_ok(), "{key}");
            row[key] = json!(value+"x");
            assert_eq!(parse(&format!("{row}\n{END}"), 0).unwrap_err(), BAD_ROW);
        }
    }

    #[test]
    fn wire_bytes_and_number_of_containers_have_independent_caps() {
        let mut data = String::new();
        for id in 0..MAX_CONTAINERS { data.push_str(&format!("{}\n",fixture(id))); }
        assert_eq!(parse(&format!("{data}{END}"), 0).unwrap().len(), MAX_CONTAINERS);
        let extra = format!("{data}{}\n{END}",fixture(MAX_CONTAINERS));
        assert!(parse(&extra, 0).unwrap_err().contains("2048"));
        let exact = format!("{}{}\n{END}",fixture(1),
            " ".repeat(MAX_OUTPUT as usize - fixture(1).to_string().len() - 1 - END.len()));
        assert_eq!(parse(&read_output(exact.as_bytes()).unwrap(), 0).unwrap().len(), 1);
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

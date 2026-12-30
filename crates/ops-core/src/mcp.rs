//! MCP request policy. No I/O is possible until a request has been validated.
use crate::{allowed_command, remote_path, valid_text, Result};

pub const PROTOCOL: &str = "2025-11-25";
pub fn negotiate(version: &str) -> &str {
    match version {
        "2024-11-05" | "2025-03-26" | "2025-06-18" | PROTOCOL => version,
        _ => PROTOCOL,
    }
}

#[derive(Debug, PartialEq)]
pub enum Operation<'a> {
    ListServers,
    Exec { id: &'a str, command: &'static str },
    Status { id: &'a str },
    Files { id: &'a str, path: &'a str },
}

pub fn validate<'a>(
    tool: &str,
    args: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
) -> Result<Operation<'a>> {
    let mut id = None;
    let mut command = None;
    let mut path = None;
    for (key, value) in args {
        let value = value.ok_or("参数必须是字符串")?;
        let slot = match (tool, key) {
            ("exec_command" | "get_status" | "list_files", "serverId") => &mut id,
            ("exec_command", "command") => &mut command,
            ("list_files", "path") => &mut path,
            _ => return Err("工具或参数名无效".into()),
        };
        if slot.replace(value).is_some() {
            return Err("参数重复".into());
        }
    }
    let id = || id.filter(|v| valid_text(v, 128)).ok_or_else(|| "缺少有效的 serverId".to_owned());
    match tool {
        "list_servers" => Ok(Operation::ListServers),
        "get_status" => Ok(Operation::Status { id: id()? }),
        "exec_command" => Ok(Operation::Exec {
            id: id()?,
            command: allowed_command(command.ok_or("缺少 command")?)?,
        }),
        "list_files" => Ok(Operation::Files {
            id: id()?,
            path: remote_path(path.unwrap_or("."))?,
        }),
        _ => Err("未知工具".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: (&str, Option<&str>) = ("serverId", Some("test-server"));
    #[test]
    fn supported_versions() {
        assert_eq!(negotiate("2025-06-18"), "2025-06-18");
        assert_eq!(negotiate("unknown"), PROTOCOL);
    }

    #[test]
    fn four_operations() {
        let id = "test-server";
        assert_eq!(validate("list_servers", []), Ok(Operation::ListServers));
        assert_eq!(validate("get_status", [ID]), Ok(Operation::Status { id }));
        assert_eq!(validate("list_files", [ID]), Ok(Operation::Files { id, path:"." }));
        assert_eq!(validate("exec_command", [ID, ("command", Some("date"))]),
                   Ok(Operation::Exec { id, command:"date" }));
    }

    #[test]
    fn only_documented_command_literals_can_reach_exec() {
        let approved = ["whoami", "hostname", "uname -a", "uptime", "df -h", "free -m", "pwd", "date", "id"];
        assert_eq!(crate::COMMANDS, approved);
        for command in approved {
            assert_eq!(validate("exec_command", [ID, ("command", Some(command))]),
                Ok(Operation::Exec { id: "test-server", command }));
            for suffix in [" ", "\r", "\n", "\0", "; date", " | id", " > file", " && whoami"] {
                let changed = format!("{command}{suffix}");
                assert!(validate("exec_command", [ID, ("command", Some(&changed))]).is_err());
            }
            assert!(validate("exec_command", [
                ID, ("command", Some(command)), ("confirmed", Some("true"))
            ]).is_err());
        }
    }

    #[test]
    fn no_implicit_server_or_arbitrary_parameters() {
        assert!(validate("get_status", []).is_err());
        assert!(validate("list_servers", [ID]).is_err());
        assert!(validate("list_files", [ID, ("path", None)]).is_err());
        assert!(validate("list_files", [ID, ("path", Some("a\nb"))]).is_err());
        assert!(validate("get_status", [ID, ID]).is_err());
        assert!(validate("get_status", [ID, ("host", Some("other"))]).is_err());
        assert!(validate("exec_command", [ID, ("command", Some("date && uptime"))]).is_err());
        assert!(validate("exec_command", [ID]).is_err());
        assert!(validate("shell", []).is_err());
    }
}

//! Pure MCP request policy. Callers still authorize each validated operation.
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

#[derive(Clone, Copy)]
enum Tool {
    ListServers,
    Exec,
    Status,
    Files,
}

fn tool_named(name: &str) -> Option<Tool> {
    match name {
        "list_servers" => Some(Tool::ListServers),
        "exec_command" => Some(Tool::Exec),
        "get_status" => Some(Tool::Status),
        "list_files" => Some(Tool::Files),
        _ => None,
    }
}

/// Validate a decoded call before route lookup. A non-string argument is
/// represented by None. Pass every occurrence when the decoder retains duplicates.
pub fn validate<'a>(
    tool: &str,
    args: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
) -> Result<Operation<'a>> {
    validate_args(tool_named(tool).ok_or("未知工具")?, args)
}

fn validate_args<'a>(
    tool: Tool,
    args: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
) -> Result<Operation<'a>> {
    let mut id = None;
    let mut command = None;
    let mut path = None;
    for (key, value) in args {
        let value = value.ok_or("参数必须是字符串")?;
        let slot = match (tool, key) {
            (Tool::Exec | Tool::Status | Tool::Files, "serverId") => &mut id,
            (Tool::Exec, "command") => &mut command,
            (Tool::Files, "path") => &mut path,
            _ => return Err("工具或参数名无效".into()),
        };
        if slot.replace(value).is_some() {
            return Err("参数重复".into());
        }
    }
    let id = || id.filter(|v| valid_text(v, 128)).ok_or_else(|| "缺少有效的 serverId".to_owned());
    match tool {
        Tool::ListServers => Ok(Operation::ListServers),
        Tool::Status => Ok(Operation::Status { id: id()? }),
        Tool::Exec => Ok(Operation::Exec {
            id: id()?,
            command: allowed_command(command.ok_or("缺少 command")?)?,
        }),
        Tool::Files => Ok(Operation::Files {
            id: id()?,
            path: remote_path(path.unwrap_or("."))?,
        }),
    }
}

/// A borrowed view of a decoded JSON value. Keep absent fields distinct from
/// null and expose repeated members if the decoder preserves them.
pub trait RpcValue<'a>: Copy {
    fn string(self) -> Option<&'a str>;
    /// Only integer tokens qualify. Do not coerce floats, exponents or strings.
    fn integer(self) -> Option<i128>;
    /// Only objects have members, including the empty object.
    fn members(self) -> Option<impl Iterator<Item = (&'a str, Self)>>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestId<'a> {
    String(&'a str),
    Integer(i128),
}

/// Only a Call with an Ok operation may proceed to the usual route and
/// authorization checks. A rejected known call is a tool result (isError).
#[derive(Debug, PartialEq)]
pub enum Decision<'a> {
    Notification,
    Error { id: Option<RequestId<'a>>, code: i32, message: &'static str },
    Initialize { id: RequestId<'a>, version: &'a str },
    Ping { id: RequestId<'a> },
    ListTools { id: RequestId<'a> },
    Call { id: RequestId<'a>, name: &'a str, operation: Result<Operation<'a>> },
}

// Inspect only fields used for dispatch, in one pass and constant space.
// An ambiguous field must never select a method, id, tool or argument object.
fn fields<'a, V: RpcValue<'a>, const N: usize>(
    value: V,
    keys: [&str; N],
) -> Option<[Option<V>; N]> {
    let mut found = [None; N];
    for (key, value) in value.members()? {
        if let Some(i) = keys.iter().position(|&k| k == key) {
            if found[i].replace(value).is_some() {
                return None;
            }
        }
    }
    Some(found)
}

fn initialize_version<'a, V: RpcValue<'a>>(params: Option<V>) -> Option<&'a str> {
    let Some(params) = params else {
        return Some(PROTOCOL);
    };
    match fields(params, ["protocolVersion"])? {
        [None] => Some(PROTOCOL),
        [Some(value)] => value.string().map(negotiate),
    }
}

/// Classify one decoded frame from [`crate::read_frame`]. No store, audit or
/// transport is consulted. An error without a valid id uses JSON null.
pub fn classify<'a, V: RpcValue<'a>>(request: V) -> Decision<'a> {
    let invalid = Decision::Error { id: None, code: -32600, message: "Invalid Request" };
    let Some([Some(version), Some(method), id, params]) =
        fields(request, ["jsonrpc", "method", "id", "params"])
    else {
        return invalid;
    };
    let (Some("2.0"), Some(method)) = (version.string(), method.string()) else {
        return invalid;
    };
    // A notification never reaches method dispatch or inspects parameter values.
    let Some(id) = id else {
        return Decision::Notification;
    };
    let id = match (id.string(), id.integer()) {
        (Some(s), None) => RequestId::String(s),
        (None, Some(n)) if (i64::MIN as i128..=u64::MAX as i128).contains(&n) => {
            RequestId::Integer(n)
        }
        _ => return invalid,
    };
    let error = |code, message| Decision::Error { id: Some(id), code, message };
    let invalid_params = || error(-32602, "Invalid params");
    match method {
        "initialize" => match initialize_version(params) {
            Some(version) => Decision::Initialize { id, version },
            None => invalid_params(),
        },
        "ping" | "tools/list" if params.is_some_and(|p| p.members().is_none()) => invalid_params(),
        "ping" => Decision::Ping { id },
        "tools/list" => Decision::ListTools { id },
        "tools/call" => {
            let Some([Some(name), arguments]) = params.and_then(|p| fields(p, ["name", "arguments"]))
            else {
                return invalid_params();
            };
            let Some(name) = name.string() else {
                return invalid_params();
            };
            let args = arguments.and_then(RpcValue::members);
            if arguments.is_some() && args.is_none() {
                return invalid_params();
            }
            let Some(tool) = tool_named(name) else {
                return error(-32602, "Unknown tool");
            };
            let args = args.into_iter().flatten().map(|(key, value)| (key, value.string()));
            Decision::Call { id, name, operation: validate_args(tool, args) }
        }
        _ => error(-32601, "Method not found"),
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

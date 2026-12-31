use ops_core::mcp::{classify, validate, Decision, Operation, RequestId, RpcValue, PROTOCOL};
use ops_core::{check_access, read_frame, MAX_REQUEST};
use Value::*;

// Keep the decoded member sequence intact, including duplicate keys. Unread
// makes a premature inspection of a notification or invalid request observable.
#[derive(Clone, Copy)]
enum Value<'a> {
    Object(&'a [(&'a str, Value<'a>)]),
    Text(&'a str),
    Integer(i128),
    Float,
    Null,
    Boolean,
    Array,
    Unread,
}

impl<'a> RpcValue<'a> for Value<'a> {
    fn string(self) -> Option<&'a str> {
        match self {
            Text(s) => Some(s),
            Unread => panic!("unexpected string access"),
            _ => None,
        }
    }

    fn integer(self) -> Option<i128> {
        match self {
            Integer(n) => Some(n),
            Unread => panic!("unexpected integer access"),
            _ => None,
        }
    }

    fn members(self) -> Option<impl Iterator<Item = (&'a str, Self)>> {
        match self {
            Object(fields) => Some(fields.iter().copied()),
            Unread => panic!("unexpected object access"),
            _ => None,
        }
    }
}

const SERVER: (&str, Option<&str>) = ("serverId", Some("fixture"));
const VERSION: (&str, Value) = ("jsonrpc", Text("2.0"));
const ID: RequestId = RequestId::Integer(7);
const INVALID: Decision = Decision::Error { id: None, code: -32600, message: "Invalid Request" };
const BAD_PARAMS: Decision = Decision::Error { id: Some(ID), code: -32602, message: "Invalid params" };
const UNKNOWN_TOOL: Decision = Decision::Error { id: Some(ID), code: -32602, message: "Unknown tool" };
const NOT_FOUND: Decision = Decision::Error { id: Some(ID), code: -32601, message: "Method not found" };

fn check_request(method: &str, params: Option<Value<'_>>, expected: Decision<'_>) {
    let mut fields = vec![VERSION, ("method", Text(method)), ("id", Integer(7))];
    if let Some(params) = params {
        fields.push(("params", params));
    }
    assert_eq!(classify(Object(&fields)), expected);
}

fn check_call(name: &str, args: &[(&str, Value<'_>)], result: ops_core::Result<Operation<'_>>) {
    check_request(
        "tools/call",
        Some(Object(&[("name", Text(name)), ("arguments", Object(args))])),
        Decision::Call { id: ID, name, operation: result },
    );
}

#[test]
fn malformed_envelopes_are_invalid_even_without_an_id() {
    for value in [Null, Boolean, Array, Integer(1), Float, Text("ping"), Object(&[])] {
        assert_eq!(classify(value), INVALID);
    }
    assert_eq!(classify(Object(&[VERSION])), INVALID);
    assert_eq!(classify(Object(&[("method", Text("ping"))])), INVALID);
    for version in [Text("1.0"), Null, Integer(2), Boolean, Array, Object(&[])] {
        assert_eq!(classify(Object(&[("jsonrpc", version), ("method", Text("ping"))])), INVALID);
    }
    for method in [Null, Integer(1), Float, Boolean, Array, Object(&[])] {
        assert_eq!(classify(Object(&[VERSION, ("method", method)])), INVALID);
    }
}

#[test]
fn string_and_integer_ids_are_preserved_on_success_and_error() {
    for (raw, id) in [
        (Text(""), RequestId::String("")),
        (Text("007\n测"), RequestId::String("007\n测")),
        (Integer(0), RequestId::Integer(0)),
        (Integer(i64::MIN as i128), RequestId::Integer(i64::MIN as i128)),
        (Integer(u64::MAX as i128), RequestId::Integer(u64::MAX as i128)),
    ] {
        assert_eq!(
            classify(Object(&[VERSION, ("id", raw), ("method", Text("ping"))])),
            Decision::Ping { id }
        );
        assert_eq!(
            classify(Object(&[VERSION, ("id", raw), ("method", Text("tools/call"))])),
            Decision::Error { id: Some(id), code: -32602, message: "Invalid params" }
        );
    }
}

#[test]
fn only_server_id_in_arguments_selects_the_target() {
    let id = RequestId::String("request-7");
    for (arguments, operation) in [
        (Object(&[]), Err("缺少有效的 serverId".into())),
        (Object(&[("serverId", Text("fixture"))]), Ok(Operation::Status { id: "fixture" })),
    ] {
        let params = Object(&[
            ("name", Text("get_status")), ("serverId", Unread), ("arguments", arguments),
        ]);
        assert_eq!(
            classify(Object(&[
                VERSION, ("method", Text("tools/call")), ("id", Text("request-7")),
                ("serverId", Unread), ("params", params),
            ])),
            Decision::Call { id, name: "get_status", operation }
        );
    }
}

#[test]
fn explicit_null_and_invalid_ids_cannot_dispatch_or_become_notifications() {
    for id in [
        Null, Boolean, Array, Object(&[]), Float,
        Integer(i64::MIN as i128 - 1), Integer(u64::MAX as i128 + 1),
    ] {
        for method in ["tools/call", "fixture/missing"] {
            assert_eq!(
                classify(Object(&[VERSION, ("id", id), ("method", Text(method)), ("params", Unread)])),
                INVALID
            );
        }
    }
}

#[test]
fn absent_ids_skip_dispatch_including_unknown_and_malformed_calls() {
    for method in [
        "initialize", "ping", "tools/list", "tools/call",
        "notifications/initialized", "notifications/other", "fixture/missing",
    ] {
        for params in [Unread, Null, Object(&[("name", Text("list_servers"))])] {
            assert_eq!(
                classify(Object(&[VERSION, ("method", Text(method)), ("params", params)])),
                Decision::Notification
            );
        }
    }
    for method in ["notifications/initialized", "notifications/other", "fixture/missing", ""] {
        check_request(method, Some(Unread), NOT_FOUND);
    }
}

#[test]
fn known_methods_require_object_params_when_present() {
    for method in ["initialize", "ping", "tools/list", "tools/call"] {
        for params in [Null, Array, Boolean, Text("fixture"), Integer(0), Float] {
            check_request(method, Some(params), BAD_PARAMS);
        }
    }
    for params in [None, Some(Object(&[]))] {
        check_request("ping", params, Decision::Ping { id: ID });
        check_request("tools/list", params, Decision::ListTools { id: ID });
        check_request("initialize", params, Decision::Initialize { id: ID, version: PROTOCOL });
        check_request("tools/call", params, BAD_PARAMS);
    }
}

#[test]
fn initialize_checks_only_the_version_and_ignores_client_claims() {
    for (input, version) in [
        ("2024-11-05", "2024-11-05"), ("2025-03-26", "2025-03-26"),
        ("2025-06-18", "2025-06-18"), (PROTOCOL, PROTOCOL), ("fixture", PROTOCOL),
    ] {
        check_request(
            "initialize",
            Some(Object(&[("protocolVersion", Text(input)), ("capabilities", Unread), ("clientInfo", Unread)])),
            Decision::Initialize { id: ID, version },
        );
    }
    for bad in [Null, Array, Boolean, Integer(0), Float, Object(&[])] {
        check_request("initialize", Some(Object(&[("protocolVersion", bad)])), BAD_PARAMS);
    }
}

#[test]
fn call_shape_is_checked_before_tool_lookup() {
    check_request("tools/call", Some(Object(&[("arguments", Object(&[]))])), BAD_PARAMS);
    for name in [Null, Array, Boolean, Integer(0), Float, Object(&[])] {
        check_request("tools/call", Some(Object(&[("name", name)])), BAD_PARAMS);
    }
    for name in ["list_servers", "get_status", "exec_command", "list_files", "fixture-tool"] {
        for args in [Null, Array, Boolean, Integer(0), Float, Text("fixture")] {
            check_request(
                "tools/call",
                Some(Object(&[("name", Text(name)), ("arguments", args)])),
                BAD_PARAMS,
            );
        }
    }
    for name in ["", "fixture-tool", "get_status ", "LIST_SERVERS"] {
        check_request(
            "tools/call",
            Some(Object(&[("name", Text(name)), ("arguments", Object(&[("serverId", Unread)]))])),
            UNKNOWN_TOOL,
        );
    }
}

#[test]
fn omitted_arguments_mean_an_empty_object_for_all_four_tools() {
    for name in ["list_servers", "get_status", "list_files", "exec_command"] {
        for params in [
            Object(&[("name", Text(name))]),
            Object(&[("name", Text(name)), ("arguments", Object(&[]))]),
        ] {
            let operation = if name == "list_servers" {
                Ok(Operation::ListServers)
            } else {
                Err("缺少有效的 serverId".into())
            };
            check_request("tools/call", Some(params), Decision::Call { id: ID, name, operation });
        }
    }
}

#[test]
fn non_string_argument_values_are_tool_errors() {
    let target = ("serverId", Text("fixture"));
    for value in [Null, Boolean, Array, Integer(1), Float, Object(&[])] {
        let error = || Err("参数必须是字符串".into());
        check_call("get_status", &[("serverId", value)], error());
        check_call("exec_command", &[target, ("command", value)], error());
        check_call("list_files", &[target, ("path", value)], error());
    }
}

#[test]
fn duplicate_dispatch_fields_never_select_a_winner() {
    for duplicate in [
        VERSION, ("jsonrpc", Text("1.0")), ("method", Text("ping")),
        ("id", Null), ("id", Integer(7)), ("params", Object(&[])),
    ] {
        assert_eq!(
            classify(Object(&[
                VERSION, ("method", Text("tools/call")), ("id", Integer(7)),
                ("params", Unread), duplicate,
            ])),
            INVALID
        );
    }
    for duplicate in [
        ("name", Text("list_servers")), ("name", Text("other")),
        ("arguments", Object(&[])), ("arguments", Null),
    ] {
        check_request(
            "tools/call",
            Some(Object(&[("name", Text("list_servers")), ("arguments", Object(&[])), duplicate])),
            BAD_PARAMS,
        );
    }
    check_request(
        "initialize",
        Some(Object(&[("protocolVersion", Text(PROTOCOL)), ("protocolVersion", Text("2025-03-26"))])),
        BAD_PARAMS,
    );
}

#[test]
fn unknown_tools_are_rejected_before_reading_arguments() {
    for name in ["", "list_servers ", "GET_STATUS", "read_file", "fixture-tool"] {
        assert_eq!(validate(name, []), Err("未知工具".into()));
        assert_eq!(validate(name, [SERVER]), Err("未知工具".into()));
        assert_eq!(validate(name, [("fixture-field", None)]), Err("未知工具".into()));
        let unread = std::iter::once_with(|| panic!("unknown tool inspected arguments"));
        assert_eq!(validate(name, unread), Err("未知工具".into()));
    }
}

#[test]
fn duplicate_arguments_never_choose_a_target_command_or_directory() {
    let command = ("command", Some("uptime"));
    let path = ("path", Some("fixture-dir"));
    for tool in ["get_status", "exec_command", "list_files"] {
        for duplicate in [SERVER, ("serverId", Some("other"))] {
            assert_eq!(validate(tool, [SERVER, duplicate]), Err("参数重复".into()));
        }
    }
    for duplicate in [command, ("command", Some("date"))] {
        assert_eq!(validate("exec_command", [command, SERVER, duplicate]), Err("参数重复".into()));
    }
    for duplicate in [path, ("path", Some("other-dir"))] {
        assert_eq!(validate("list_files", [path, SERVER, duplicate]), Err("参数重复".into()));
    }
    let target = ("serverId", Text("fixture"));
    for (name, key, first, second) in [
        ("get_status", "serverId", "fixture", "other"),
        ("exec_command", "command", "id", "date"),
        ("list_files", "path", "dir-a", "dir-b"),
    ] {
        let mut args = vec![(key, Text(first)), (key, Text(second))];
        if key != "serverId" {
            args.push(target);
        }
        check_call(name, &args, Err("参数重复".into()));
    }
}

#[test]
fn server_and_path_limits_count_utf8_bytes_without_truncating() {
    let id = "服".repeat(42) + "ab";
    let path = "目".repeat(1365) + "/";
    assert_eq!((id.len(), path.len()), (128, 4096));
    assert_eq!(
        validate("list_files", [("path", Some(path.as_str())), ("serverId", Some(&id))]),
        Ok(Operation::Files { id: &id, path: &path })
    );
    let long_id = id + "x";
    let long_path = path + "x";
    for tool in ["get_status", "exec_command", "list_files"] {
        assert_eq!(
            validate(tool, [("serverId", Some(long_id.as_str()))]),
            Err("缺少有效的 serverId".into())
        );
    }
    assert_eq!(
        validate("list_files", [SERVER, ("path", Some(&long_path))]),
        Err("无效的远程路径".into())
    );
}

#[test]
fn blank_and_control_values_fail_before_an_operation_is_returned() {
    for bad in ["", "  ", "\u{3000}", "fixture\0", "fixture\n", "fixture\u{85}"] {
        check_call("get_status", &[("serverId", Text(bad))], Err("缺少有效的 serverId".into()));
        check_call(
            "exec_command",
            &[("serverId", Text(bad)), ("command", Text("uptime"))],
            Err("缺少有效的 serverId".into()),
        );
        check_call(
            "list_files",
            &[("serverId", Text("fixture")), ("path", Text(bad))],
            Err("无效的远程路径".into()),
        );
    }
}

#[test]
fn long_methods_are_unknown_and_oversized_frames_do_not_consume_the_next_line() {
    assert_eq!(MAX_REQUEST, 1024 * 1024);
    let prefix = r#"{"jsonrpc":"2.0","id":7,"method":""#;
    let suffix = "\"}\n";
    let mut method = String::from("tools/call");
    method.push_str(&"x".repeat(MAX_REQUEST - prefix.len() - suffix.len() - method.len()));
    let exact = format!("{prefix}{method}{suffix}");
    assert_eq!(exact.len(), MAX_REQUEST);
    check_request(&method, Some(Unread), NOT_FOUND);
    assert_eq!(classify(Object(&[VERSION, ("method", Text(&method))])), Decision::Notification);

    let ping = format!("{prefix}ping{suffix}");
    // One extra byte with LF already consumed, then a longer line that needs draining.
    let input = format!("{exact} {exact}{ping}{prefix}{method}extra{ping}{ping}");
    let mut reader = std::io::BufReader::with_capacity(4096, input.as_bytes());
    let mut next = || read_frame(&mut reader).unwrap();
    assert_eq!(next().unwrap().unwrap(), exact.as_bytes());
    for _ in 0..2 {
        assert_eq!(next(), Some(Err("请求过长".into())));
        assert_eq!(next().unwrap().unwrap(), ping.as_bytes());
    }
    assert_eq!(next(), None);
}

#[test]
fn long_names_keys_and_values_are_rejected_without_echo_or_prefix_matching() {
    let long = "fixture".repeat(100_000);
    let name = format!("list_servers{long}");
    let key = format!("serverId{long}");
    let command = format!("uptime{long}");
    let target = ("serverId", Text("fixture"));
    check_request("tools/call", Some(Object(&[("name", Text(&name))])), UNKNOWN_TOOL);
    check_call("get_status", &[(&key, Text("fixture"))], Err("工具或参数名无效".into()));
    check_call("get_status", &[("serverId", Text(&long))], Err("缺少有效的 serverId".into()));
    check_call("list_files", &[target, ("path", Text(&long))], Err("无效的远程路径".into()));
    check_call(
        "exec_command",
        &[target, ("command", Text(&command))],
        Err("命令不在只读白名单中".into()),
    );
}

#[test]
fn only_the_four_tools_and_nine_exact_commands_produce_operations() {
    let id = "fixture";
    let target = ("serverId", Text(id));
    check_call("list_servers", &[], Ok(Operation::ListServers));
    check_call("get_status", &[target], Ok(Operation::Status { id }));
    check_call("list_files", &[target], Ok(Operation::Files { id, path: "." }));
    check_call("list_files", &[target, ("path", Text("a b"))], Ok(Operation::Files { id, path: "a b" }));
    let approved = ["whoami", "hostname", "uname -a", "uptime", "df -h", "free -m", "pwd", "date", "id"];
    assert_eq!(ops_core::COMMANDS, approved);
    for command in approved {
        let input = command.to_owned();
        check_call(
            "exec_command",
            &[("command", Text(&input)), target],
            Ok(Operation::Exec { id, command }),
        );
        for suffix in [" ", "\n", "\0", " | id", " && date"] {
            let changed = format!("{input}{suffix}");
            check_call(
                "exec_command",
                &[target, ("command", Text(&changed))],
                Err("命令不在只读白名单中".into()),
            );
        }
    }
    for name in ["read_file", "terminal_input", "list_services", "get_processes", "connect"] {
        check_request("tools/call", Some(Object(&[("name", Text(name))])), UNKNOWN_TOOL);
    }
}

#[test]
fn extra_flags_cannot_authorize_an_otherwise_valid_call() {
    let target = ("serverId", Text("fixture"));
    for flag in ["confirmed", "authorized", "mcp", "fingerprint"] {
        let extra = (flag, Text("true"));
        let denied = || Err("工具或参数名无效".into());
        check_call("list_servers", &[extra], denied());
        check_call("get_status", &[target, extra], denied());
        check_call("list_files", &[target, extra], denied());
        check_call("exec_command", &[target, ("command", Text("date")), extra], denied());
    }
}

#[test]
fn core_access_denials_do_not_reveal_which_grant_is_missing() {
    for bits in 0..7 {
        assert_eq!(
            check_access(bits & 1 != 0, bits & 2 != 0, bits & 4 != 0),
            Err("此连接未授权给 MCP，或缺少主机指纹/私钥".into())
        );
    }
    assert_eq!(check_access(true, true, true), Ok(()));
}

//! Exercise the actual stdio process on temporary, non-connectable profiles.
use serde_json::{json, Value};
use std::{fs, io::{BufRead, BufReader, Write}, process::{Command, Stdio}};

fn shared_profile(dir: &std::path::Path) -> Value {
    json!({
        "id":"example", "name":"Test", "host":"example.invalid", "port":22, "username":"test",
        "auth":"key", "keyPath":dir.join("unused-key"),
        "fingerprint":format!("SHA256:{}", "A".repeat(43)), "mcp":true
    })
}

#[test]
fn stdio_permissions_and_framing() {
    let temp = tempfile::tempdir().unwrap();
    let mut profile = shared_profile(temp.path());
    profile["favorite"] = json!(true);
    profile["lastUsedAt"] = json!(123456789);
    let mut profiles = vec![profile.clone()];
    for (id, pin) in [("unpinned", Value::Null), ("empty", json!("")), ("malformed", json!("SHA256:bad"))] {
        let mut row = profile.clone();
        row["id"] = json!(id);
        row["fingerprint"] = pin;
        profiles.push(row);
    }
    profile["id"] = json!("private");
    profile["mcp"] = json!(false);
    profiles.push(profile);
    fs::write(temp.path().join("servers.json"), serde_json::to_vec(&profiles).unwrap()).unwrap();

    let mut child = Command::new(env!("CARGO_BIN_EXE_ops-mcp"))
        .env("HARBOR_SSH_DATA", temp.path())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut input = child.stdin.take().unwrap();
    let requests = [
        json!({"jsonrpc":"2.0","id":"hello","method":"initialize","params":{"protocolVersion":"2025-06-18"}}),
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_servers"}}),
        json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{
            "name":"exec_command","arguments":{"serverId":"example","command":"date; id"}}}),
        json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{
            "name":"get_status","arguments":{"serverId":"private"}}}),
        json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{
            "name":"list_files","arguments":{"serverId":"private","path":"."}}}),
    ];
    for request in requests { writeln!(&mut input, "{request}").unwrap(); }
    writeln!(&mut input, "invalid").unwrap();
    writeln!(&mut input, "{}", json!({"jsonrpc":"2.0","id":6,"method":"ping"})).unwrap();
    drop(input);
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let text = std::str::from_utf8(&out.stdout).unwrap();
    assert!(!text.contains("unused-key"));
    assert!(!text.contains("SHA256:"));
    let replies: Vec<Value> = text.lines().map(|s| serde_json::from_str(s).unwrap()).collect();
    assert_eq!(replies.len(), 8);
    assert_eq!(replies[0]["result"]["protocolVersion"], "2025-06-18");
    let tools = replies[1]["result"]["tools"].as_array().unwrap();
    let mut names = tools.iter().map(|t| t["name"].as_str().unwrap()).collect::<Vec<_>>();
    names.sort_unstable();
    assert_eq!(names, ["exec_command", "get_status", "list_files", "list_servers"]);
    assert!(!replies[1].to_string().contains("systemctl"));
    let listed: Value = serde_json::from_str(replies[2]["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0], json!({"id":"example", "name":"Test", "host":"example.invalid",
        "port":22, "username":"test"}));
    for reply in &replies[3..=5] { assert_eq!(reply["result"]["isError"], true); }
    assert!(replies[3]["result"]["content"][0]["text"].as_str().unwrap().contains("白名单"));
    for reply in &replies[4..=5] {
        assert!(reply["result"]["content"][0]["text"].as_str().unwrap().contains("未授权"));
    }
    assert_eq!(replies[6]["error"]["code"], -32700);
    assert_eq!(replies[7]["id"], 6);
}

#[test]
fn running_process_reloads_permissions_for_each_tool() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("servers.json");
    let mut profile = shared_profile(temp.path());
    fs::write(&path, json!([profile]).to_string()).unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_ops-mcp"))
        .env("HARBOR_SSH_DATA", temp.path())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let mut request = |id: i32, name: &str, args: Value| {
        let message = json!({"jsonrpc":"2.0", "method":"tools/call", "id":id,
            "params":{"name":name, "arguments":args}});
        writeln!(input, "{message}").unwrap();
        let mut line = String::new();
        output.read_line(&mut line).unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["id"], id);
        reply["result"].clone()
    };
    let first = request(1, "list_servers", json!({}));
    assert!(first["content"][0]["text"].as_str().unwrap().contains("example"));

    // Omitting the opt-in field must immediately remove all access, including by known ID.
    profile.as_object_mut().unwrap().remove("mcp");
    fs::write(&path, json!([profile]).to_string()).unwrap();
    let second = request(2, "list_servers", json!({}));
    assert_eq!(second["content"][0]["text"], "[]");
    for (id, tool, args) in [
        (3, "exec_command", json!({"serverId":"example","command":"uptime"})),
        (4, "get_status", json!({"serverId":"example"})),
        (5, "list_files", json!({"serverId":"example","path":"."})),
    ] {
        let denied = request(id, tool, args);
        assert_eq!(denied["isError"], true);
        assert!(denied["content"][0]["text"].as_str().unwrap().contains("未授权"));
    }
    drop(input);
    assert!(child.wait().unwrap().success());
}

#[test]
fn jump_authorization_is_rechecked_for_listing_and_all_remote_tools() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("servers.json");
    let mut target = shared_profile(temp.path());
    target["jumpProfileId"] = json!("middle");
    let mut entry = shared_profile(temp.path());
    entry["id"] = json!("entry");
    entry["host"] = json!("entry.invalid");
    entry["mcp"] = json!(false);
    let mut middle = entry.clone();
    middle["id"] = json!("middle");
    middle["host"] = json!("middle.invalid");
    middle["jumpProfileId"] = json!("entry");
    let mut child = Command::new(env!("CARGO_BIN_EXE_ops-mcp"))
        .env("HARBOR_SSH_DATA", temp.path())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let mut call = |name: &str, args: Value| {
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name":name,"arguments":args}});
        writeln!(input, "{request}").unwrap();
        let mut line = String::new();
        output.read_line(&mut line).unwrap();
        assert!(!line.contains("unused-key") && !line.contains("SHA256:"));
        let reply: Value = serde_json::from_str(&line).unwrap();
        reply["result"].clone()
    };
    fs::write(&path, json!([entry,middle,target]).to_string()).unwrap();
    let result = call("list_servers", json!({}));
    let listed: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["id"], "example");
    assert!(listed[0].get("jumpProfileId").is_none());

    for issue in ["password", "missing", "invalid"] {
        let mut rows = json!([entry,middle,target]);
        match issue {
            "password" => {
                rows[0]["auth"] = json!("password");
                rows[0]["keyPath"] = Value::Null;
            }
            "missing" => rows[1]["fingerprint"] = Value::Null,
            _ => rows[0]["fingerprint"] = json!("SHA256:bad"),
        }
        fs::write(&path, rows.to_string()).unwrap();
        assert_eq!(call("list_servers", json!({}))["content"][0]["text"], "[]");
        for (name, args) in [
            ("exec_command", json!({"serverId":"example","command":"uptime"})),
            ("list_files", json!({"serverId":"example","path":"."})),
            ("get_status", json!({"serverId":"example"})),
        ] {
            let denied = call(name, args);
            assert_eq!(denied["isError"], true);
            let text = denied["content"][0]["text"].as_str().unwrap();
            assert!(text.contains("未授权") && text.contains("跳板机"));
        }
    }
    drop(input);
    assert!(child.wait().unwrap().success());
}

fn audit_child(root: &std::path::Path) -> std::process::Child {
    Command::new(env!("CARGO_BIN_EXE_ops-mcp"))
        .env("HARBOR_SSH_DATA", root)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap()
}

// Protocol-only traffic must leave the data directory untouched. Drain stdout
// while feeding stdin so even a large frame cannot block on a full output pipe.
fn protocol_replies(frames: &[u8]) -> Vec<Value> {
    let dir = tempfile::tempdir().unwrap();
    let mut child = audit_child(dir.path());
    let mut input = child.stdin.take().unwrap();
    let out = std::thread::scope(|scope| {
        scope.spawn(move || input.write_all(frames).unwrap());
        child.wait_with_output().unwrap()
    });
    assert!(out.status.success());
    assert!(dir.path().read_dir().unwrap().next().is_none());
    let stdout = std::str::from_utf8(&out.stdout).unwrap();
    assert!(stdout.is_empty() || stdout.ends_with('\n'));
    stdout.split_terminator('\n').map(|line| {
        assert_eq!(line, line.trim());
        let reply: Value = serde_json::from_str(line).unwrap();
        assert_eq!(reply["jsonrpc"], "2.0");
        assert!(reply.get("id").is_some());
        assert_ne!(reply.get("result").is_some(), reply.get("error").is_some());
        reply
    }).collect()
}

fn rpc_error(id: Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

#[test]
fn malformed_params_return_one_error_per_request_without_audit() {
    let replies = protocol_replies(br#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":[]}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":false}
{"jsonrpc":"2.0","id":3,"method":"ping","params":null}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":"fixture"}
{"jsonrpc":"2.0","id":5,"method":"tools/call"}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"arguments":{}}}
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":42,"arguments":{"command":"date"}}}
{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"list_servers","arguments":null}}
{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"exec_command","arguments":false}}
{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"get_status","arguments":[]}}
{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"list_files","arguments":null}}
{"jsonrpc":"2.0","id":12,"method":"ping","params":{}}
"#);
    assert_eq!(replies.len(), 12);
    for (i, reply) in replies[..11].iter().enumerate() {
        assert_eq!(*reply, rpc_error(json!(i + 1), -32602, "Invalid params"));
    }
    assert_eq!(replies[11], json!({"jsonrpc":"2.0","id":12,"result":{}}));
}

#[test]
fn omitted_arguments_dispatch_like_an_empty_object() {
    let dir = tempfile::tempdir().unwrap();
    let mut child = audit_child(dir.path());
    let mut input = child.stdin.take().unwrap();
    let tools = ["list_servers", "get_status", "list_files", "exec_command"];
    for name in tools {
        for params in [json!({"name":name}), json!({"name":name,"arguments":{}})] {
            let request = json!({"jsonrpc":"2.0","id":name,"method":"tools/call","params":params});
            writeln!(input, "{request}").unwrap();
        }
    }
    drop(input);
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let stdout = std::str::from_utf8(&out.stdout).unwrap();
    let mut replies = stdout.lines().map(|line| serde_json::from_str::<Value>(line).unwrap());
    let audit = fs::read_to_string(dir.path().join("audit.jsonl")).unwrap();
    let mut events = audit.lines().map(|line| serde_json::from_str::<Value>(line).unwrap());
    for name in tools {
        let reply = replies.next().unwrap();
        assert_eq!(reply, replies.next().unwrap());
        assert_eq!(reply["id"], name);
        let list = name == "list_servers";
        assert_eq!(reply["result"]["isError"], !list);
        assert_eq!(reply["result"]["content"][0]["text"], if list { "[]" } else { "缺少有效的 serverId" });
        for _ in 0..2 {
            let event = events.next().unwrap();
            assert_eq!(event["tool"], name);
            assert_eq!(event["success"], list);
            assert!(event["serverId"].is_null() && event.get("command").is_none());
        }
    }
    assert!(replies.next().is_none() && events.next().is_none());
}

#[test]
fn notifications_are_silent_and_never_call_tools() {
    let replies = protocol_replies(br#"{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"a"}}
{"jsonrpc":"2.0","method":"notifications/other","params":123}
{"jsonrpc":"2.0","method":"custom"}
{"jsonrpc":"2.0","method":"ping"}
{"jsonrpc":"2.0","method":"tools/call","params":{"name":"list_servers","arguments":{}}}
{"jsonrpc":"2.0","method":"tools/call","params":false}
{"jsonrpc":"2.0","id":"a","method":"notifications/cancelled"}
{"jsonrpc":"2.0","id":"b","method":"custom","params":123}
{"jsonrpc":"2.0","id":"c","method":"ping"}
"#);
    assert_eq!(replies, [
        rpc_error(json!("a"), -32601, "Method not found"),
        rpc_error(json!("b"), -32601, "Method not found"),
        json!({"jsonrpc":"2.0","id":"c","result":{}}),
    ]);
}

#[test]
fn invalid_ids_and_non_objects_do_not_interrupt_following_requests() {
    let replies = protocol_replies(br#"[{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_servers","arguments":{}}}]
"ping"
123
false
null
{"jsonrpc":"2.0","id":true,"method":"ping"}
{"jsonrpc":"2.0","id":{},"method":"ping"}
{"jsonrpc":"2.0","id":[],"method":"ping"}
{"jsonrpc":"2.0","id":null,"method":"tools/call","params":{"name":"list_servers","arguments":{}}}
{"jsonrpc":"2.0","id":1.5,"method":"tools/call","params":{"name":"list_servers","arguments":{}}}
{"jsonrpc":"2.0","id":1.0,"method":"ping"}
{"jsonrpc":"2.0","id":1e3,"method":"ping"}
{"jsonrpc":"2.0","id":"01\nnext","method":"ping"}
{"jsonrpc":"2.0","id":-9223372036854775808,"method":"ping"}
{"jsonrpc":"2.0","id":18446744073709551615,"method":"ping"}
"#);
    assert_eq!(replies.len(), 15);
    for reply in &replies[..12] {
        assert_eq!(*reply, rpc_error(Value::Null, -32600, "Invalid Request"));
    }
    for (reply, id) in replies[12..].iter().zip([json!("01\nnext"), json!(i64::MIN), json!(u64::MAX)]) {
        assert_eq!(*reply, json!({"jsonrpc":"2.0","id":id,"result":{}}));
    }
}

#[test]
fn initialize_defaults_missing_versions_and_ignores_client_metadata() {
    let replies = protocol_replies(br#"{"jsonrpc":"2.0","id":1,"method":"initialize"}
{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"capabilities":false,"clientInfo":[]}}
{"jsonrpc":"2.0","id":3,"method":"initialize","params":{"protocolVersion":"unsupported"}}
{"jsonrpc":"2.0","id":4,"method":"initialize","params":{"protocolVersion":42}}
{"jsonrpc":"2.0","id":5,"method":"initialize","params":{"protocolVersion":null}}
{"jsonrpc":"2.0","id":6,"method":"initialize","params":{"protocolVersion":"2025-03-26","clientInfo":"fixture","capabilities":null}}
"#);
    assert_eq!(replies.len(), 6);
    let default = &replies[0]["result"];
    assert_eq!(default["protocolVersion"], ops_ssh::ops_core::mcp::PROTOCOL);
    assert_eq!(default["capabilities"], json!({"tools":{}}));
    for (i, reply) in replies[..3].iter().enumerate() {
        assert_eq!(reply["id"], i + 1);
        assert_eq!(&reply["result"], default);
    }
    for id in [4, 5] {
        assert_eq!(replies[id - 1], rpc_error(json!(id), -32602, "Invalid params"));
    }
    let mut negotiated = default.clone();
    negotiated["protocolVersion"] = json!("2025-03-26");
    assert_eq!(replies[5], json!({"jsonrpc":"2.0","id":6,"result":negotiated}));
}

#[test]
fn oversized_and_bad_frames_do_not_consume_the_next_line() {
    use ops_ssh::ops_core::MAX_REQUEST;
    let ping = b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n";
    let mut frames = vec![b' '; MAX_REQUEST];
    frames.push(b'\n'); // Just over the limit, with LF already consumed.
    frames.extend_from_slice(ping);
    frames.extend(std::iter::repeat_n(b' ', MAX_REQUEST + 1));
    // A valid-looking tail must be drained with the oversized frame.
    frames.extend_from_slice(br#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_servers","arguments":{}}}
"#);
    frames.extend_from_slice(ping);
    frames.extend_from_slice(b"{broken\n");
    frames.extend_from_slice(ping);
    frames.extend_from_slice(b"\xff\n");
    frames.extend_from_slice(ping);
    let pong = json!({"jsonrpc":"2.0","id":1,"result":{}});
    let too_large = rpc_error(Value::Null, -32600, "Request too large");
    let parse = rpc_error(Value::Null, -32700, "Parse error");
    assert_eq!(protocol_replies(&frames), [
        too_large.clone(), pong.clone(), too_large, pong.clone(),
        parse.clone(), pong.clone(), parse, pong,
    ]);
}

#[test]
fn running_server_observes_reset_and_manual_import_without_restarting() {
    use ops_ssh::{FingerprintTarget, Store};
    let temp = tempfile::tempdir().unwrap();
    let db = Store(temp.path().into());
    fs::write(db.file(), json!([shared_profile(temp.path())]).to_string()).unwrap();
    let mut child = audit_child(temp.path());
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let mut list = || {
        let message = json!({"jsonrpc":"2.0", "method":"tools/call", "id":1,
            "params":{"name":"list_servers", "arguments":{}}});
        writeln!(input, "{message}").unwrap();
        let mut line = String::new();
        output.read_line(&mut line).unwrap();
        let reply: Value = serde_json::from_str(&line).unwrap();
        let body = reply["result"]["content"][0]["text"].as_str().unwrap();
        serde_json::from_str::<Vec<Value>>(body).unwrap()
    };
    let target = || FingerprintTarget::from(&db.get("example").unwrap());
    assert_eq!(list()[0]["id"], "example");
    db.reset_fingerprint(&target()).unwrap();
    assert!(list().is_empty());
    // Even an opt-in made while the pin is missing must not activate on manual import.
    let mut pending = db.get("example").unwrap();
    pending.mcp = true;
    db.save(pending).unwrap();
    db.import_fingerprint(&target(), &format!("SHA256:{}=", "A".repeat(43))).unwrap();
    assert!(list().is_empty());
    let mut renewed = db.get("example").unwrap();
    renewed.mcp = true;
    db.save(renewed).unwrap();
    assert_eq!(list()[0]["id"], "example");
    drop(input);
    assert!(child.wait().unwrap().success());
}

#[test]
fn desktop_input_and_broadcast_are_not_mcp_tools() {
    let dir = tempfile::tempdir().unwrap();
    let mut child = audit_child(dir.path());
    let mut input = child.stdin.take().unwrap();
    for (id, name) in ["terminal_input", "broadcast", "audit_broadcast", "export_terminal_text", "audit_terminal_copy"].iter().enumerate() {
        let message = json!({"jsonrpc":"2.0","id":id,"method":"tools/call",
            "params":{"name":name,"arguments":{"data":"fixture-only","broadcastEnter":true}}});
        writeln!(input, "{message}").unwrap();
    }
    drop(input);
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let replies: Vec<Value> = std::str::from_utf8(&out.stdout).unwrap().lines()
        .map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(replies.len(), 5);
    assert!(replies.iter().all(|r| r["error"]["message"] == "Unknown tool"));
    let raw = fs::read_to_string(dir.path().join("audit.jsonl")).unwrap();
    assert!(!raw.contains("fixture-only") && !raw.contains("broadcast"));
}

#[test]
fn desktop_process_queries_are_rejected_as_tools_and_commands() {
    check_snapshot_is_private(
        &["list_processes", "get_processes", "process_status", "listProcesses"],
        &["ps", "env LC_ALL=C ps -e -ww -o pid=PID -o ppid=PPID -o user:64=USER -o pcpu=CPU -o pmem=MEM -o rss=RSS -o stat=STAT -o etime=ETIME -o comm=COMM --sort=-pcpu"],
        "comm=COMM",
    );
}

#[test]
fn desktop_filesystem_queries_stay_private_while_df_h_is_still_allowed() {
    assert_eq!(ops_ssh::ops_core::allowed_command("df -h").unwrap(), "df -h");
    check_snapshot_is_private(
        &["list_filesystems", "listFilesystems", "list_disks", "get_disks"],
        &["df", "df -P -k", "df -Pk", r"env LC_ALL=C df -P -k && printf 'HARBOR_DISKS_END\n'"],
        "HARBOR_DISKS_END",
    );
}

#[test]
fn desktop_port_queries_are_rejected_as_tools_and_commands() {
    check_snapshot_is_private(
        &["list_ports", "get_ports", "list_listening_ports", "listPorts"],
        &["ss", "ss -lntu", "ss -lntup", r"env LC_ALL=C ss -H -O -l -n -t -u -p && printf 'HARBOR_PORTS_END\n'"],
        "HARBOR_PORTS_END",
    );
}

#[test]
fn desktop_container_queries_are_rejected_as_tools_and_commands() {
    check_snapshot_is_private(
        &["list_containers", "get_containers", "container_status", "listContainers"],
        &["docker ps", "docker ps --all", r#"env LC_ALL=C docker --host=unix:///var/run/docker.sock ps --all --format '{"id":{{json .ID}},"name":{{json .Names}},"image":{{json .Image}},"state":{{json .State}},"status":{{json .Status}},"createdAt":{{json .CreatedAt}},"ports":{{json .Ports}}}' && printf 'HARBOR_DOCKER_END\n'"#],
        "docker",
    );
}

fn check_snapshot_is_private(names: &[&str], commands: &[&str], command_fragment: &str) {
    let dir = tempfile::tempdir().unwrap();
    let mut child = audit_child(dir.path());
    let mut input = child.stdin.take().unwrap();
    for (id, name) in names.iter().enumerate() {
        let message = json!({"jsonrpc":"2.0","id":id,"method":"tools/call",
            "params":{"name":name,"arguments":{"sessionId":"fixture-only"}}});
        writeln!(input, "{message}").unwrap();
    }
    for (i, command) in commands.iter().enumerate() {
        let message = json!({"jsonrpc":"2.0","id":names.len()+i,"method":"tools/call",
            "params":{"name":"exec_command","arguments":{"serverId":"fixture-only","command":command}}});
        writeln!(input, "{message}").unwrap();
    }
    drop(input);
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let replies: Vec<Value> = std::str::from_utf8(&out.stdout).unwrap().lines()
        .map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(replies.len(), names.len()+commands.len());
    assert!(replies[..names.len()].iter().all(|r| r["error"]["message"] == "Unknown tool"));
    for r in &replies[names.len()..] {
        assert_eq!(r["result"]["isError"], true);
        assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("白名单"));
    }
    let raw = fs::read_to_string(dir.path().join("audit.jsonl")).unwrap();
    assert!(!raw.contains("fixture-only") && !raw.contains(command_fragment));
    assert!(names.iter().all(|name| !raw.contains(name)));
}

#[test]
fn subprocess_audits_tools_without_echoing_arguments_or_results() {
    let temp = tempfile::tempdir().unwrap();
    let mut profile = shared_profile(temp.path());
    profile["mcp"] = json!(false);
    fs::write(temp.path().join("servers.json"), json!([profile]).to_string()).unwrap();
    let mut child = audit_child(temp.path());
    let mut input = child.stdin.take().unwrap();
    for (id, (tool, arguments)) in [
        ("list_servers", json!({})),
        ("exec_command", json!({"serverId":"example","command":"df -h"})),
        ("exec_command", json!({"serverId":"example","command":"echo fake-secret-command"})),
        ("get_status", json!({"serverId":"example","password":"mock-password-9182"})),
        ("list_files", json!({"serverId":"example","path":"/mock-private-path"})),
        ("unknown-test-input", json!({"serverId":"unrecognized-input"})),
    ].into_iter().enumerate() {
        let request = json!({"jsonrpc":"2.0", "id":id, "method":"tools/call",
            "params":{"name":tool,"arguments":arguments}});
        writeln!(input, "{request}").unwrap();
    }
    drop(input);
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    assert_eq!(std::str::from_utf8(&output.stdout).unwrap().lines().count(), 6);

    let raw = fs::read_to_string(temp.path().join("audit.jsonl")).unwrap();
    for value in ["mock-password-9182", "password", "fake-secret-command", "mock-private-path",
                  "unknown-test-input", "unrecognized-input", "SHA256:", "unused-key",
                  "example.invalid", "output", "未授权", "arguments"] {
        assert!(!raw.contains(value));
    }
    let events: Vec<Value> = raw.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    assert_eq!(events.len(), 6);
    for (i, tool) in ["list_servers","exec_command","exec_command","get_status","list_files","unknown"]
        .iter().enumerate() {
        let row = &events[i];
        assert_eq!(row["source"], "mcp");
        assert_eq!(row["category"], "mcp");
        assert_eq!(row["tool"], *tool);
        assert!(row["timestamp"].is_u64() && row["durationMs"].is_u64());
        assert_eq!(row["success"], i == 0);
        if (1..=4).contains(&i) {
            assert_eq!(row["serverId"], "example");
            assert_eq!(row["serverName"], "Test");
        } else {
            assert!(row["serverId"].is_null());
        }
        if i == 1 { assert_eq!(row["command"], "df -h"); }
        else { assert!(row.get("command").is_none()); }
    }
}

#[test]
fn independent_processes_and_desktop_share_one_journal() {
    use ops_ssh::{audit::{Action, Target}, Store};
    let temp = tempfile::tempdir().unwrap();
    let db = Store(temp.path().into());
    let mut children: Vec<_> = (0..4).map(|_| audit_child(temp.path())).collect();
    let pids: Vec<_> = children.iter().map(|c| c.id()).collect();
    for id in 0..60 {
        let call = json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":"list_servers","arguments":{}}});
        for child in &mut children {
            writeln!(child.stdin.as_mut().unwrap(), "{call}").unwrap();
        }
        db.audit().record(&Target::default(), Action::Fill("模拟桌面"), true);
    }
    for mut child in children {
        drop(child.stdin.take());
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success());
        assert_eq!(std::str::from_utf8(&out.stdout).unwrap().lines().count(), 60);
    }
    let snapshot = db.audit().read().unwrap();
    assert_eq!(snapshot.events.len(), 300);
    assert_eq!(snapshot.events.iter().filter(|e| e.source == "desktop").count(), 60);
    assert_eq!(snapshot.events.iter().filter(|e| e.tool.as_deref() == Some("list_servers")).count(), 240);
    for pid in pids {
        assert_eq!(snapshot.events.iter().filter(|e| e.source == "mcp" && e.process_id == pid).count(), 60);
    }
    assert!(snapshot.events.iter().all(|e| e.success));
    assert_eq!(fs::read_to_string(snapshot.path).unwrap().lines().count(), 300);
}

#[test]
fn failed_log_write_does_not_change_tool_reply() {
    let temp = tempfile::tempdir().unwrap();
    fs::create_dir(temp.path().join("audit.jsonl")).unwrap();
    let mut child = audit_child(temp.path());
    let call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_servers","arguments":{}}});
    writeln!(child.stdin.take().unwrap(), "{call}").unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let reply: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(reply["result"]["isError"], false);
    assert_eq!(reply["result"]["content"][0]["text"], "[]");
}

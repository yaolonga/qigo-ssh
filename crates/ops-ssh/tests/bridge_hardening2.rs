//! Pure checks at the command allowlist, profile decoder and direct-tcpip opener.
use ops_ssh::{ops_core::{allowed_command, COMMANDS}, Profile, Result};
use serde_json::{json, Value};

#[allow(dead_code)] // No Session or worker is needed for the in-memory opener.
#[path = "../src/bridge.rs"]
mod bridge;

fn destination() -> Value {
    json!({
        "id": "fixture", "name": "下一跳", "username": "demo", "auth": "password",
        "host": "Edge.invalid", "port": 22, "jumpProfileId": "outer"
    })
}

fn profile(host: &str) -> Profile {
    let mut dest: Profile = serde_json::from_value(destination()).unwrap();
    dest.host = host.to_owned();
    dest
}

fn reject_host(host: &str) {
    let err = bridge::open_channel::<()>(&profile(host), |_, _| panic!("unexpected channel open"))
        .unwrap_err();
    assert_eq!(err, "请填写主机名或 IP 地址和有效端口 (1–65535)");
}

#[test]
fn a_profile_cannot_select_a_command_or_channel_type() {
    for field in ["command", "Command", "COMMAND", "cmd", "op", "channelType"] {
        for request in ["direct-tcpip", "DiReCt-TcPiP", "exec", "unknown", "id", ""] {
            let mut value = destination();
            value[field] = json!(request);
            assert!(serde_json::from_value::<Profile>(value).is_err());
        }
    }
}

#[test]
fn exec_rejects_unknown_empty_and_extended_names_without_echo() {
    // Remote::exec checks this exact allowlist before opening an exec channel.
    let long = format!("id{}", " ".repeat(256 * 1024));
    let marker = ["id", "?PaSsWoRd=", "fixture-", "diagnostic"].concat();
    for command in ["direct-tcpip", "exec", "unknown", "", "\u{3000}", &long, &marker] {
        assert_eq!(allowed_command(command).unwrap_err(), "命令不在只读白名单中");
    }
}

#[test]
fn exec_matches_the_case_of_each_command_and_option() {
    for &command in COMMANDS {
        assert_eq!(allowed_command(command).unwrap(), command);
        for (i, ch) in command.char_indices().filter(|(_, ch)| ch.is_ascii_lowercase()) {
            let mut variant = command.to_owned();
            variant.replace_range(i..i + 1, &ch.to_ascii_uppercase().to_string());
            assert_eq!(allowed_command(&variant).unwrap_err(), "命令不在只读白名单中");
        }
    }
}

#[test]
fn endpoint_keys_are_required_and_case_sensitive() {
    for field in ["host", "port"] {
        let mut value = destination();
        let original = value.as_object_mut().unwrap().remove(field).unwrap();
        assert!(serde_json::from_value::<Profile>(value.clone()).is_err());
        value[field.to_uppercase()] = original.clone();
        assert!(serde_json::from_value::<Profile>(value.clone()).is_err());
        value[field] = original;
        assert!(serde_json::from_value::<Profile>(value).is_err());
    }
}

#[test]
fn endpoint_types_are_not_coerced() {
    let mut value = destination();
    for host in [json!(null), json!(true), json!(22), json!(["Edge.invalid"]), json!({})] {
        value["host"] = host;
        assert!(serde_json::from_value::<Profile>(value.clone()).is_err());
    }
    let mut value = destination();
    for port in [json!(""), json!(" "), json!(22.0), json!([22]), json!({"value": 22})] {
        value["port"] = port;
        assert!(serde_json::from_value::<Profile>(value.clone()).is_err());
    }
}

#[test]
fn internal_labels_and_separators_count_without_folding_host_case() {
    let longest = ["X"; 127].join(".");
    let middle = format!("a.{}.b", "a-B".repeat(21));
    assert_eq!(longest.len(), 253);
    for host in [longest.as_str(), &middle, "EdGe_1.ExAmPle", "2001:0DB8::AbCd", "::FfFf:192.0.2.2"] {
        bridge::open_channel(&profile(host), |name, port| {
            assert_eq!((name, port), (host, 22));
            Ok(())
        }).unwrap();
    }
    reject_host(&format!("a.{}.b", "X".repeat(64)));
    reject_host(&format!("{longest}x"));
}

#[test]
fn whitespace_and_overlong_inputs_are_never_trimmed_or_truncated() {
    let padding = "\u{3000}".repeat(128 * 1024);
    for host in ["\u{200b}", " Edge.invalid", "Edge.invalid\u{a0}", &padding] {
        reject_host(host);
    }
    reject_host(&format!("{padding}Edge.invalid"));
    reject_host(&format!("Edge.invalid{padding}"));
}

#[test]
fn malformed_endpoints_do_not_disclose_embedded_login_or_query_data() {
    let marker = ["fixture-", "marker"].concat();
    for host in [
        ["ssh", "://", "demo", ":", &marker, "@Edge.invalid"].concat(),
        ["demo", "%3A", &marker, "%40Edge.invalid"].concat(),
        ["Edge.invalid", "?password=", &marker].concat(),
    ] {
        reject_host(&host);
    }
}

#[test]
fn transient_open_failures_are_redacted_before_any_relay_exists() {
    // Unlike retryable stream I/O, a failed channel open must stop the handshake.
    let dest = profile("EdGe.invalid");
    for code in [-37, -9, -30] {
        let err = bridge::open_channel::<()>(&dest, |_, _| {
            let detail = concat!("EdGe.invalid\r\n", "PaSsWoRd=", "fixture-", "marker");
            Err(ssh2::Error::new(ssh2::ErrorCode::Session(code), detail))
        }).unwrap_err();
        assert_eq!(err, "无法打开 direct-tcpip 通道，请检查跳板机转发权限和下一跳地址");
    }
}

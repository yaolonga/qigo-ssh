//! Only temporary saved profiles. Valid entries always get a zero TCP/DNS budget.
use ops_ssh::{ReachabilityError, Route, Store};
use serde_json::{json, Value};
use std::{fs, time::Duration};

fn row(id: &str, host: &str) -> Value {
    json!({
        "id": id, "name": id, "host": host, "port": 22,
        "username": "fixture-user", "auth": "password"
    })
}

fn route(rows: Value, id: &str) -> Result<Route, String> {
    let dir = tempfile::tempdir().unwrap();
    let store = Store(dir.path().into());
    fs::write(store.file(), serde_json::to_vec(&rows).unwrap()).unwrap();
    store.route(id)
}

fn expect_timeout(route: &Route, name: &str, jump: bool) {
    let result = route.check_reachability(Some(Duration::ZERO)).unwrap();
    assert_eq!(result.error, Some(ReachabilityError::Timeout));
    assert_eq!(json!(result), json!({
        "checkedName": name, "isJump": jump, "reachable": false,
        "latencyMs": 0, "error": "timeout", "message": "检测超时"
    }));
}

#[test]
fn empty_store_missing_target_and_duplicate_ids_fail_before_detection() {
    let entry = row("a", "host.invalid");
    for (rows, id) in [(json!([]), "a"), (json!([entry]), ""), (json!([entry]), "missing")] {
        assert_eq!(route(rows, id).unwrap_err(), "连接不存在");
    }
    let mut empty_id = entry.clone();
    empty_id["id"] = json!("");
    for rows in [json!([empty_id]), json!([entry, entry])] {
        assert_eq!(route(rows, "a").unwrap_err(), "servers.json 中的连接 ID 无效或重复");
    }
}

const INVALID_ENDPOINT: &str = "请填写主机名或 IP 地址和有效端口 (1–65535)";

#[test]
fn malformed_names_and_embedded_credentials_are_never_echoed() {
    for host in [
        "", " ", "\t", "a\0b", "bad\nhost", "a b", "a..b", ".host", "host.",
        "-host", "host-", "例.invalid", "host:22", "fixture-user@host.invalid",
        "ssh://fixture-user:fixture-secret@host.invalid", "host.invalid/?token=fixture-secret",
        &"x".repeat(64), &format!("{}.{}.{}.{}", "a".repeat(63), "b".repeat(63),
                                   "c".repeat(63), "d".repeat(62)),
    ] {
        assert_eq!(route(json!([row("a", host)]), "a").unwrap_err(), INVALID_ENDPOINT);
    }
}

#[test]
fn malformed_ipv6_and_embedded_ipv4_are_rejected_by_the_store() {
    for host in [
        ":", "2001:db8:1", "2001::db8::1", "2001:gg::1", "2001:db8:::1", "12345::1",
        "1:2:3:4:5:6:7:8:9", "[2001:db8::1]", "[::1]:22", "fe80::1%eth0",
        "::ffff:192.0.2.256", "::ffff:192.0.02.1",
    ] {
        assert_eq!(route(json!([row("a", host)]), "a").unwrap_err(), INVALID_ENDPOINT);
    }
}

#[test]
fn port_zero_and_non_u16_json_fail_at_their_respective_boundaries() {
    let mut entry = row("a", "host.invalid");
    entry["port"] = json!(0);
    assert_eq!(route(json!([entry]), "a").unwrap_err(), INVALID_ENDPOINT);
    for port in [json!(-1), json!(65536), json!(u64::MAX), json!(2.5), json!("22"),
                 json!(false), Value::Null] {
        entry["port"] = port;
        assert_eq!(route(json!([entry]), "a").unwrap_err(), "servers.json 格式错误，已保留原文件");
    }
}

#[test]
fn numeric_ipv4_lookalikes_cannot_fall_back_to_system_resolution() {
    for host in [
        "256.0.2.1", "192.0.2.999", "192.00.2.1", "0192.0.2.1", "192.1",
        "192.0.1", "192.0.2.1.2", "3221225985", "0xc0000201", "0XC0.0.2.1",
    ] {
        // The shared hostname grammar accepts these as DNS labels.
        let saved = route(json!([row("a", host)]), "a").unwrap();
        assert_eq!(saved.check_reachability(Some(Duration::ZERO)).unwrap_err(),
                   "请填写有效的目标 IPv4 地址");
    }
}

#[test]
fn valid_literal_and_hostname_boundaries_timeout_without_network_io() {
    let longest = ["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61)].join(".");
    for host in [
        "A", "Mixed_Case-2.invalid", "192.0.2.999.invalid", "0xc0.example", &longest,
        "0.0.0.0", "255.255.255.255", "192.0.2.1", "::", "2001:db8::1",
        "2001:0DB8:0000:0000:0000:0000:0000:0001", "::ffff:192.0.2.1",
    ] {
        for port in [1, 65535] {
            let mut entry = row("a", host);
            entry["port"] = json!(port);
            let saved = route(json!([entry]), "a").unwrap();
            expect_timeout(&saved, "a", false);
        }
    }
}

#[test]
fn only_the_first_hop_supplies_the_address_and_result_name() {
    let mut entry = row("入口", "entry.invalid");
    let mut middle = row("中转", "192.0.2.999");
    middle["jumpProfileId"] = json!("入口");
    let mut target = row("目标", "target.invalid");
    target["jumpProfileId"] = json!("中转");
    let chain = route(json!([target, middle, entry]), "目标").unwrap();
    expect_timeout(&chain, "入口", true);

    entry["host"] = json!("192.0.2.999");
    middle["host"] = json!("middle.invalid");
    let chain = route(json!([target, middle, entry]), "目标").unwrap();
    assert_eq!(chain.check_reachability(Some(Duration::ZERO)).unwrap_err(),
               "请填写有效的目标 IPv4 地址");
}

#[test]
fn same_endpoint_and_rechecks_keep_separate_names_without_disclosing_login_fields() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store(dir.path().into());
    let mut a = row("a", "same.invalid");
    a["auth"] = json!("key");
    a["keyPath"] = json!(dir.path().join("fixture-key-never-read"));
    a["fingerprint"] = json!("fixture-pin");
    let mut b = row("b", "same.invalid");
    b["username"] = json!("");
    let before = serde_json::to_vec(&[a, b]).unwrap();
    fs::write(store.file(), &before).unwrap();
    for id in ["a", "b", "a"] {
        expect_timeout(&store.route(id).unwrap(), id, false);
    }
    assert_eq!(fs::read(store.file()).unwrap(), before);
}

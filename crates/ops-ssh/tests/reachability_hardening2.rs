//! Pure entry checks and completed-result bands. No store, resolver or socket.
use ops_ssh::{Profile, Reachability, ReachabilityError};
use serde_json::json;
use std::time::Duration;

const BAD_ENDPOINT: &str = "请填写主机名或 IP 地址和有效端口 (1–65535)";
const TICK: Duration = Duration::from_nanos(1);
const CAP: Duration = Duration::from_secs(10);

fn entry(host: &str, port: u16) -> Profile {
    serde_json::from_value(json!({
        "id": "entry", "name": "入口", "host": host, "port": port,
        "auth": "password", "username": ""
    }))
    .unwrap()
}

fn reject(host: &str) {
    let profile = entry(host, 22);
    for budget in [Duration::ZERO, Duration::MAX] {
        assert_eq!(
            profile.reachability_budget(Some(budget)).unwrap_err(),
            BAD_ENDPOINT
        );
    }
}

#[test]
fn hostname_limits_apply_to_interior_labels_and_separators() {
    let many = ["a"; 127].join(".");
    assert_eq!(many.len(), 253);
    for host in [many.clone(), format!("_.{}._end", "A-1".repeat(21))] {
        assert_eq!(entry(&host, 1).reachability_budget(Some(TICK)), Ok(TICK));
    }
    reject(&format!("x{many}"));
    reject(&format!("a.{}.b", "x".repeat(64)));
    for host in [
        "a.-b.c", "a.b-.c", "a.\u{200b}b.c", "a\u{3002}b", "a\u{a0}", " a.b", "a.b ",
    ] {
        reject(host);
    }
}

#[test]
fn ipv6_compression_must_leave_space_for_the_embedded_ipv4_pair() {
    for host in [
        "ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255",
        "2001:db8:1:2:3::192.0.2.1",
        "2001:db8:1:2:3:4:5::",
        "2001:db8::1:22", // final hextet, not an attached port
    ] {
        assert_eq!(entry(host, 1).reachability_budget(None), Ok(Duration::from_secs(3)));
    }
    for host in [
        "2001:db8:1:2:3:4::192.0.2.1",
        "2001:db8:1:2:3:192.0.2.1",
        "2001:db8:1:2:3:4:5:6::",
        "::ffff:192.0.2.1:22",
        "::ffff:0xc0.0.2.1",
        "fe80::1%3",
        "fe80::1%25zone",
        "[2001:db8::1]:65535",
    ] {
        reject(host);
    }
}

#[test]
fn all_numeric_mixed_bases_are_checked_before_the_timeout_shortcut() {
    for host in ["0.0Xc0.2.0x01", "0xFF.255.0XfF.255", "00.0.0.0"] {
        let profile = entry(host, 65535);
        assert_eq!(
            profile.reachability_budget(Some(Duration::ZERO)).unwrap_err(),
            "请填写有效的目标 IPv4 地址"
        );
        let named = entry(&format!("{host}.node_1"), 65535);
        assert_eq!(named.reachability_budget(Some(Duration::ZERO)), Ok(Duration::ZERO));
    }
}

#[test]
fn zero_port_precedes_numeric_address_and_timeout_checks() {
    for host in ["node.invalid", "2001:db8::1", "0x01.2.3.4"] {
        for budget in [Duration::ZERO, Duration::MAX] {
            assert_eq!(
                entry(host, 0).reachability_budget(Some(budget)).unwrap_err(),
                BAD_ENDPOINT
            );
        }
    }
}

#[test]
fn port_edges_preserve_submillisecond_budgets_and_cap_before_arithmetic() {
    for port in [1, 2, 65534, 65535] {
        let profile = entry("::ffff:192.0.2.1", port);
        for duration in [Duration::ZERO, TICK, CAP - TICK, CAP] {
            assert_eq!(profile.reachability_budget(Some(duration)), Ok(duration));
        }
        for duration in [CAP + TICK, Duration::MAX - TICK, Duration::MAX] {
            assert_eq!(profile.reachability_budget(Some(duration)), Ok(CAP));
        }
    }
}

#[test]
fn embedded_login_and_query_data_never_reach_validation_messages() {
    let user = "fixture-user";
    let secret = ["demo-", "marker"].concat();
    for host in [
        ["ssh", "://", user, ":", &secret, "@[2001:db8::1]:22"].concat(),
        [user, "%3A", &secret, "%40node.invalid"].concat(),
        ["node.invalid", "?password=", &secret].concat(),
    ] {
        reject(&host);
    }
}

fn reply(latency_ms: u64, reachable: bool) -> Reachability {
    Reachability {
        checked_name: "入口".into(),
        is_jump: true,
        reachable,
        latency_ms,
        error: (!reachable).then_some(ReachabilityError::Refused),
        message: if reachable { "TCP 可达" } else { "连接被拒绝" },
    }
}

#[test]
fn completed_bands_match_the_desktop_at_each_threshold() {
    for (ms, band) in [
        (0, "fast"), (19, "fast"), (20, "normal"), (99, "normal"),
        (100, "slow"), (299, "slow"), (300, "verySlow"), (10_000, "verySlow"),
    ] {
        assert_eq!(reply(ms, true).latency_band(), band);
        assert_eq!(reply(ms, false).latency_band(), "unreachable");
    }
}

#[test]
fn unsafe_integer_latency_is_unknown_even_on_failure() {
    let max_safe = (1_u64 << 53) - 1;
    assert_eq!(reply(max_safe, true).latency_band(), "verySlow");
    assert_eq!(reply(max_safe, false).latency_band(), "unreachable");
    for ms in [max_safe + 1, u64::MAX] {
        for status in [true, false] {
            assert_eq!(reply(ms, status).latency_band(), "unknown");
        }
    }
}

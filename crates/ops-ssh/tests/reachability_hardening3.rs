//! In-memory first hops and synthetic resolver / connector results only.
use ops_ssh::{Profile, Reachability, ReachabilityError};
use serde_json::json;
use std::{
    io::{self, ErrorKind},
    net::{SocketAddr, SocketAddrV6},
    time::{Duration, Instant},
};

fn entry(name: &str, host: &str) -> Profile {
    serde_json::from_value(json!({
        "id": "first", "name": name, "host": host, "port": 22,
        "username": "", "auth": "password"
    })).unwrap()
}

fn reject_name(name: &str) {
    let first = entry(name, "first.invalid");
    for timeout in [Some(Duration::ZERO), None] {
        assert_eq!(first.reachability_budget(timeout).unwrap_err(), "检测入口名称无效");
    }
}

#[test]
fn checked_name_limit_counts_the_original_utf8_including_modifiers() {
    let name = format!("{}🧑\u{200d}💻", "栖".repeat(39));
    assert_eq!(name.len(), 128);
    let first = entry(&name, "first.invalid");
    assert_eq!(first.reachability_budget(None), Ok(Duration::from_secs(3)));
    reject_name(&format!("{name} "));
    reject_name(&"栖".repeat(32 * 1024));
}

#[test]
fn visible_unicode_keeps_joiners_selectors_and_combining_accents() {
    for name in [" 入口 e\u{301} ", "می\u{200c}روم", "✈\u{fe0f}", "字\u{e0100}"] {
        let first = entry(name, "first.invalid");
        assert_eq!(first.reachability_budget(Some(Duration::ZERO)), Ok(Duration::ZERO));
    }
}

#[test]
fn blank_or_modifier_only_names_do_not_supply_a_checked_name() {
    for name in ["", " \u{3000}", "\u{200c}\u{200d}", "\u{fe0f} \u{e0100}", "\u{180b}\u{180f}"] {
        reject_name(name);
    }
}

#[test]
fn controls_are_checked_at_both_edges_and_inside_the_name() {
    for c in [
        '\0', '\t', '\n', '\r', '\u{1b}', '\u{7f}', '\u{85}', '\u{ad}', '\u{34f}',
        '\u{61c}', '\u{180e}', '\u{200b}', '\u{200e}', '\u{200f}', '\u{2028}', '\u{2029}',
        '\u{202e}', '\u{2060}', '\u{2064}', '\u{2066}', '\u{2069}', '\u{206a}', '\u{206f}',
        '\u{feff}', '\u{fff9}', '\u{fffb}', '\u{1d173}', '\u{1d17a}', '\u{e0001}',
        '\u{e0020}', '\u{e007f}',
    ] {
        reject_name(&format!("{c}入口"));
        reject_name(&format!("入{c}口"));
        reject_name(&format!("入口{c}"));
    }
}

#[test]
fn decoded_entry_names_require_complete_utf8_and_cannot_hide_controls_in_escapes() {
    let wire = serde_json::to_string(&entry("é入口🧭", "first.invalid")).unwrap();
    let budget = |bytes: &[u8]| {
        serde_json::from_slice::<Profile>(bytes).ok()?.reachability_budget(None).ok()
    };
    assert_eq!(budget(wire.as_bytes()), Some(Duration::from_secs(3)));
    for end in 0..wire.len() {
        assert_eq!(budget(&wire.as_bytes()[..end]), None, "truncated at byte {end}");
    }
    for name in [r"入\u202e口", r"入\udb40\udc20口", r"\ud83e", r"\udded"] {
        assert_eq!(budget(wire.replace("é入口🧭", name).as_bytes()), None);
    }
    let duplicate = wire.replace(r#""name":"#, r#""n\u0061me":"other","name":"#);
    assert_eq!(budget(duplicate.as_bytes()), None);
}

#[test]
fn invalid_endpoint_errors_still_precede_an_invalid_checked_name() {
    let mut first = entry("\u{2029}", "0x.0.2.1");
    assert_eq!(first.reachability_budget(None).unwrap_err(), "请填写有效的目标 IPv4 地址");
    first.port = 0;
    assert_eq!(first.reachability_budget(None).unwrap_err(),
               "请填写主机名或 IP 地址和有效端口 (1–65535)");
}

#[test]
fn unfinished_hex_components_cannot_turn_numeric_input_into_a_hostname() {
    for host in ["0x", "0X.0.2.1", "192.0x.2.1", "0xc0.0.2.0X"] {
        let first = entry("入口", host);
        assert_eq!(first.reachability_budget(Some(Duration::ZERO)).unwrap_err(),
                   "请填写有效的目标 IPv4 地址");
        let named = entry("入口", &format!("{host}.invalid"));
        assert_eq!(named.reachability_budget(None), Ok(Duration::from_secs(3)));
    }
}

#[test]
fn raw_port_numbers_do_not_round_wrap_or_underflow_into_a_valid_port() {
    let raw = |number: &str| {
        let json = format!(r#"{{"id":"a","name":"入口","host":"first.invalid","port":{number},
            "username":"","auth":"password"}}"#);
        serde_json::from_str::<Profile>(&json)
    };
    assert_eq!(raw("65535").unwrap().port, u16::MAX);
    for number in [
        "-0", "-65535", "-0.1", "-1e-999", "1e-999", "65535.0000000000000001",
        "65536", "18446744073709551616", "1e999", "−1", &"9".repeat(800),
    ] {
        assert!(raw(number).is_err(), "accepted {number}");
    }
}

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(10)
}

fn peer(flow: u32, scope: u32) -> SocketAddr {
    SocketAddrV6::new("fe80::1".parse().unwrap(), 65535, flow, scope).into()
}

#[test]
fn empty_or_interrupted_resolution_at_the_deadline_is_a_timeout() {
    for addresses in [Ok(Vec::<SocketAddr>::new()), Err(ErrorKind::Interrupted.into())] {
        let result = Reachability::probe_resolved(addresses, Instant::now(), |_, _| {
            panic!("unexpected connection")
        });
        assert_eq!(result, Err(ReachabilityError::Timeout));
    }
    let lazy = std::iter::once_with(|| panic!("read an expired answer"));
    let result = Reachability::probe_resolved(Ok(lazy), Instant::now(), |_, _| {
        panic!("unexpected connection")
    });
    assert_eq!(result, Err(ReachabilityError::Timeout));
}

#[test]
fn truncated_or_invalid_diagnostics_never_supply_a_status_or_message() {
    let large = "拒绝\u{202e}\0\n".repeat(32 * 1024);
    for (kind, detail) in [
        (ErrorKind::UnexpectedEof, "timeout: [2001:db8:"),
        (ErrorKind::InvalidData, large.as_str()),
        (ErrorKind::Interrupted, ""),
    ] {
        let failure = || io::Error::new(kind, detail.to_owned());
        let dns: io::Result<[SocketAddr; 0]> = Err(failure());
        let error = Reachability::probe_resolved(dns, deadline(), |_, _| {
            panic!("unexpected connection")
        }).unwrap_err();
        assert_eq!(json!(error), "dns");
        let error = Reachability::probe_resolved(Ok([peer(0, 1)]), deadline(), |_, _| {
            Err(failure())
        }).unwrap_err();
        assert_eq!(json!(error), "other");
    }
}

#[test]
fn flow_info_does_not_repeat_an_endpoint_or_replace_its_last_failure() {
    let first = peer(7, 1);
    let second = peer(7, 2);
    let replies = [first, peer(0, 1), second, peer(1, 1)];
    let mut calls = Vec::new();
    let result = Reachability::probe_resolved(Ok(replies), deadline(), |addr, _| {
        calls.push(*addr);
        let kind = if *addr == second { ErrorKind::ConnectionRefused } else { ErrorKind::TimedOut };
        Err(kind.into())
    });
    assert_eq!(calls, [first, second]);
    assert_eq!(result, Err(ReachabilityError::Refused));
}

#[test]
fn a_long_duplicate_run_cannot_hide_a_later_success_or_consume_its_tail() {
    let first = peer(0, 0);
    let next = peer(0, u32::MAX);
    let replies = std::iter::repeat_n(first, 4096)
        .chain([next])
        .chain(std::iter::once_with(|| panic!("read past success")));
    let mut attempts = 0;
    let result = Reachability::probe_resolved(Ok(replies), deadline(), |addr, _| {
        attempts += 1;
        if *addr == first { Err(ErrorKind::UnexpectedEof.into()) } else { Ok(()) }
    });
    assert_eq!(result, Ok(()));
    assert_eq!(attempts, 2);
}

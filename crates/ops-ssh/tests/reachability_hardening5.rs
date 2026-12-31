//! Synthetic first hops and lazy resolver replies. No store, DNS or sockets.
use ops_ssh::{Profile, Reachability, ReachabilityError};
use std::{
    io::{self, ErrorKind},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6},
    time::{Duration, Instant},
};

const BAD_NAME: &str = "检测入口名称无效";
const BAD_ENDPOINT: &str = "请填写主机名或 IP 地址和有效端口 (1–65535)";

// The name is a JSON string fragment so tests can supply raw UTF-16 escapes.
fn wire(name: &str) -> String {
    format!(r#"{{"id":"first","name":"{name}","host":"entry.invalid","port":65535,
        "username":"","auth":"key"}}"#)
}

fn entry(name: &str) -> Profile {
    serde_json::from_str(&wire(name)).unwrap()
}

#[test]
fn shorthand_format_controls_are_rejected_inside_text_and_at_byte_128() {
    for c in '\u{1bca0}'..='\u{1bca3}' {
        let mut units = [0; 2];
        c.encode_utf16(&mut units);
        let escaped = format!(r"{}\u{:04x}\u{:04x}", "a".repeat(124), units[0], units[1]);
        let boundary = entry(&escaped);
        assert_eq!(boundary.name.len(), 128);
        for profile in [entry(&format!("入{c}口")), boundary] {
            assert_eq!(profile.reachability_budget(Some(Duration::ZERO)).unwrap_err(), BAD_NAME);
        }
    }
}

#[test]
fn reserved_default_ignorables_cannot_supply_or_hide_a_name() {
    let mut first = entry("入口");
    for c in std::iter::once('\u{2065}')
        .chain('\u{fff0}'..='\u{fff8}')
        .chain(std::iter::once('\u{e0000}'))
        .chain('\u{e0002}'..='\u{e001f}')
        .chain('\u{e0080}'..='\u{e00ff}')
        .chain('\u{e01f0}'..='\u{e0fff}')
    {
        for name in [c.to_string(), format!("入{c}口")] {
            first.name = name;
            assert_eq!(first.reachability_budget(None).unwrap_err(), BAD_NAME, "U+{:X}", c as u32);
        }
    }
}

#[test]
fn supplementary_selectors_between_reserved_ranges_still_accompany_text() {
    for selector in '\u{e0100}'..='\u{e01ef}' {
        let name = format!("{}字{selector}", "a".repeat(121));
        assert_eq!(name.len(), 128);
        let first = entry(&name);
        assert_eq!(first.reachability_budget(None), Ok(Duration::from_secs(3)));
        assert_eq!(first.name, name);
        assert_eq!(entry(&format!("{name}a")).reachability_budget(None).unwrap_err(), BAD_NAME);
    }
    for name in ["入\u{1bc9f}口", "入\u{1bca4}口", r"入\\u2065口"] {
        assert!(entry(name).reachability_budget(None).is_ok());
    }
}

#[test]
fn malformed_utf8_at_the_name_boundary_fails_even_with_a_complete_endpoint() {
    let valid = wire(&format!("{}🧭", "a".repeat(124)));
    let (start, end) = valid.split_once('🧭').unwrap();
    assert!(serde_json::from_slice::<Profile>(valid.as_bytes()).is_ok());
    for bad in [
        &b"\x80"[..], b"\xc0\x80", b"\xed\xa0\x80", b"\xf4\x90\x80\x80",
        b"\xc2", b"\xe5\x85", b"\xf0\x9f\xa7",
    ] {
        let bytes = [start.as_bytes(), bad, end.as_bytes()].concat();
        assert!(serde_json::from_slice::<Profile>(&bytes).is_err());
    }
}

#[test]
fn uncompressed_ipv6_checks_every_octet_of_its_ipv4_tail() {
    let mut first = entry("入口");
    for i in 0..4 {
        let mut octets = ["192", "0", "2", "1"];
        for value in ["255", "256", "-65535", "18446744073709551617", ""] {
            octets[i] = value;
            first.host = format!("2001:db8:ffff:ffff:ffff:ffff:{}", octets.join("."));
            let result = first.reachability_budget(Some(Duration::ZERO));
            if value == "255" {
                assert_eq!(result, Ok(Duration::ZERO));
            } else {
                assert_eq!(result.unwrap_err(), BAD_ENDPOINT);
            }
        }
    }
}

const IP: Ipv4Addr = Ipv4Addr::new(192, 0, 2, 1);

fn mapped(ip: Ipv4Addr, port: u16, scope: u32) -> SocketAddr {
    SocketAddrV6::new(ip.to_ipv6_mapped(), port, u32::MAX, scope).into()
}

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(10)
}

#[test]
fn only_wildcards_yield_an_empty_resolution_even_with_a_nonzero_port() {
    let answers = [
        SocketAddr::from((Ipv4Addr::UNSPECIFIED, 1)),
        SocketAddr::from((Ipv6Addr::UNSPECIFIED, u16::MAX)),
        SocketAddrV6::new(Ipv6Addr::UNSPECIFIED, 1, 1, u32::MAX).into(),
        mapped(Ipv4Addr::UNSPECIFIED, u16::MAX, 0),
        mapped(Ipv4Addr::UNSPECIFIED, 1, u32::MAX),
    ];
    let result = Reachability::probe_resolved(Ok(answers), deadline(), |_, _| {
        panic!("attempted a wildcard address")
    });
    assert_eq!(result, Err(ReachabilityError::Dns));
}

#[test]
fn unusable_tail_cannot_turn_a_truncated_failure_into_success() {
    let peer = SocketAddr::from((IP, 1));
    let wildcard = mapped(Ipv4Addr::UNSPECIFIED, 1, 0);
    let mut replies = [Some(peer), Some(wildcard), None].into_iter();
    let stream = std::iter::from_fn(|| replies.next().expect("read past end"));
    let result = Reachability::probe_resolved(Ok(stream), deadline(), |addr, _| {
        if *addr == peer {
            Err(io::Error::new(ErrorKind::UnexpectedEof, "拒绝\u{2065}\0[2001:db8:"))
        } else {
            Ok(())
        }
    });
    assert_eq!(result, Err(ReachabilityError::Other));
}

#[test]
fn mapped_aliases_keep_the_first_address_and_last_distinct_error_in_either_order() {
    let v4 = SocketAddr::from((IP, u16::MAX));
    let v6 = mapped(IP, u16::MAX, 0);
    let second = SocketAddr::from((IP, 1));
    for (first, alias) in [(v4, v6), (v6, v4)] {
        let replies = [first, second, alias];
        let mut calls = Vec::new();
        let result = Reachability::probe_resolved(Ok(replies), deadline(), |addr, _| {
            calls.push(*addr);
            let kind = if *addr == second { ErrorKind::ConnectionRefused } else { ErrorKind::TimedOut };
            Err(kind.into())
        });
        assert_eq!(calls, [first, second]);
        assert_eq!(result, Err(ReachabilityError::Refused));
    }
}

#[test]
fn scopes_and_non_mapped_ipv6_addresses_keep_distinct_attempts() {
    let peers = [
        SocketAddr::from((IP, 1)),
        mapped(IP, 1, 1),
        mapped(IP, 1, u32::MAX),
        "[::192.0.2.1]:1".parse().unwrap(),
        "[64:ff9b::192.0.2.1]:1".parse().unwrap(),
        SocketAddr::from((Ipv6Addr::LOCALHOST, 1)),
    ];
    let replies = peers.into_iter().chain(std::iter::once_with(|| panic!("read after success")));
    let mut calls = Vec::new();
    let result = Reachability::probe_resolved(Ok(replies), deadline(), |addr, _| {
        calls.push(*addr);
        if addr.ip().is_loopback() { Ok(()) } else { Err(ErrorKind::TimedOut.into()) }
    });
    assert_eq!(result, Ok(()));
    assert_eq!(calls, peers);
}

//! In-memory first hops, resolver answers and connector outcomes only.
use ops_ssh::{Profile, Reachability, ReachabilityError};
use std::{
    io::{self, ErrorKind},
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6},
    time::{Duration, Instant},
};

const BAD_NAME: &str = "检测入口名称无效";
const BAD_ENDPOINT: &str = "请填写主机名或 IP 地址和有效端口 (1–65535)";

// Both fragments may contain JSON escapes, including intentionally broken pairs.
fn decode(name: &str, host: &str) -> serde_json::Result<Profile> {
    serde_json::from_str(&format!(r#"{{"id":"first","name":"{name}","host":"{host}",
        "port":65535,"username":"","auth":"key"}}"#))
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|u| format!(r"\u{u:04x}")).collect()
}

#[test]
fn noncharacters_cannot_supply_a_name_or_hide_at_the_decoded_limit() {
    let plane_ends = (0..=16).flat_map(|plane| [0xfffe, 0xffff].map(|n| (plane << 16) | n));
    for code in (0xfdd0..=0xfdef).chain(plane_ends) {
        let c = char::from_u32(code).unwrap();
        let at_limit = format!("{}{}", "a".repeat(128 - c.len_utf8()), escaped(c));
        for name in [c.to_string(), format!("入{c}口"), at_limit] {
            let first = decode(&name, "entry.invalid").unwrap();
            assert_eq!(first.reachability_budget(Some(Duration::ZERO)).unwrap_err(),
                       BAD_NAME, "U+{code:04X}");
        }
    }
}

#[test]
fn neighboring_scalars_still_count_as_original_utf8() {
    for c in ['\u{fdcf}', '\u{fdf0}', '\u{fffd}', '\u{10000}', '\u{1fffd}', '\u{10fffd}'] {
        let prefix = "a".repeat(128 - c.len_utf8());
        let name = format!("{prefix}{}", escaped(c));
        let first = decode(&name, "entry.invalid").unwrap();
        assert_eq!(first.name, format!("{prefix}{c}"));
        assert_eq!(first.name.len(), 128);
        assert_eq!(first.reachability_budget(None), Ok(Duration::from_secs(3)));
        let over = decode(&format!("{name}x"), "entry.invalid").unwrap();
        assert_eq!(over.reachability_budget(None).unwrap_err(), BAD_NAME);
    }
}

#[test]
fn broken_second_surrogate_cannot_shorten_an_otherwise_complete_name() {
    let prefix = format!(r"{}\udbff", "a".repeat(124));
    for tail in [r"\u", r"\ud", r"\udf", r"\udff", r"\udffg", r"\udbff", r"\ue000"] {
        assert!(decode(&format!("{prefix}{tail}"), "entry.invalid").is_err());
    }
}

#[test]
fn host_limits_and_controls_apply_after_decoding_escaped_labels_and_dots() {
    let label = r"\u0061".repeat(63);
    let prefix = format!(r"{label}\u002e{label}\u002e{label}\u002e{}", r"\u0062".repeat(60));
    let host = format!(r"{prefix}\u0063");
    let first = decode("入口", &host).unwrap();
    assert_eq!(first.host.len(), 253);
    assert_eq!(first.reachability_budget(Some(Duration::ZERO)), Ok(Duration::ZERO));
    for bad in [format!(r"{host}\u0064"), format!(r"{label}\u0061\u002ex")] {
        let first = decode("入口", &bad).unwrap();
        assert_eq!(first.reachability_budget(None).unwrap_err(), BAD_ENDPOINT);
    }
    for code in 0..=31 {
        let bad = format!(r"{prefix}\u{code:04x}");
        let first = decode("入口", &bad).unwrap();
        assert_eq!(first.host.len(), 253);
        assert_eq!(first.reachability_budget(None).unwrap_err(), BAD_ENDPOINT);
    }
}

#[test]
fn every_ipv6_hextet_must_fit_without_signs_padding_overflow_or_truncation() {
    let mut first = decode("入口", "entry.invalid").unwrap();
    for i in 0..8 {
        let mut parts = ["2001", "db8", "1", "2", "3", "4", "5", "6"];
        for field in ["fFfF", "10000", "00000", "-1", "-0", "10000000000000000"] {
            parts[i] = field;
            first.host = parts.join(":");
            let budget = first.reachability_budget(Some(Duration::ZERO));
            if field == "fFfF" {
                assert_eq!(budget, Ok(Duration::ZERO));
            } else {
                assert_eq!(budget.unwrap_err(), BAD_ENDPOINT);
            }
        }
    }
}

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(10)
}

fn mapped(ip: Ipv4Addr, scope: u32) -> SocketAddr {
    SocketAddrV6::new(ip.to_ipv6_mapped(), u16::MAX, u32::MAX, scope).into()
}

#[test]
fn multicast_and_limited_broadcast_alone_leave_no_tcp_candidate() {
    for ip in [Ipv4Addr::new(224, 0, 0, 0), Ipv4Addr::new(239, 255, 255, 255), Ipv4Addr::BROADCAST] {
        let replies = [SocketAddr::from((ip, 1)), mapped(ip, 0), mapped(ip, u32::MAX)];
        let result = Reachability::probe_resolved(Ok(replies), deadline(), |_, _| {
            panic!("unexpected TCP attempt")
        });
        assert_eq!(result, Err(ReachabilityError::Dns));
    }
}

#[test]
fn scoped_ipv6_multicast_cannot_turn_an_exhausted_stream_into_success() {
    let replies = ["ff00::", "ff02::1", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"]
        .map(|ip| SocketAddrV6::new(ip.parse().unwrap(), 1, 0, u32::MAX).into());
    let result = Reachability::probe_resolved(Ok(replies), deadline(), |_, _| Ok(()));
    assert_eq!(result, Err(ReachabilityError::Dns));
}

#[test]
fn skipped_groups_and_duplicate_aliases_preserve_the_last_truncated_failure() {
    let ip = Ipv4Addr::new(192, 0, 2, 1);
    let first = SocketAddr::from((ip, u16::MAX));
    let last = "[2001:db8::2]:1".parse().unwrap();
    let group = "[ff02::1]:1".parse().unwrap();
    let broadcast = mapped(Ipv4Addr::BROADCAST, 0);
    let replies = [group, first, broadcast, last, mapped(ip, 0), group, last, broadcast];
    let mut calls = Vec::new();
    let result = Reachability::probe_resolved(Ok(replies), deadline(), |addr, _| {
        calls.push(*addr);
        if *addr == last {
            Err(io::Error::new(ErrorKind::UnexpectedEof, "拒绝\u{1b}["))
        } else {
            Err(ErrorKind::ConnectionRefused.into())
        }
    });
    assert_eq!(calls, [first, last]);
    assert_eq!(result, Err(ReachabilityError::Other));
}

#[test]
fn adjacent_ranges_and_non_mapped_ipv6_suffixes_are_not_filtered() {
    let replies = [
        SocketAddr::from(([223, 255, 255, 255], 1)),
        mapped(Ipv4Addr::new(240, 0, 0, 0), 0),
        SocketAddr::from(([255, 255, 255, 254], 1)),
        SocketAddr::from((Ipv6Addr::new(0xfeff, 0, 0, 0, 0, 0, 0, 1), 1)),
        "[2001:db8::224.0.0.1]:1".parse().unwrap(),
        "[64:ff9b::255.255.255.255]:1".parse().unwrap(),
    ];
    let mut calls = Vec::new();
    let result = Reachability::probe_resolved(Ok(replies), deadline(), |addr, _| {
        calls.push(*addr);
        Err(ErrorKind::ConnectionRefused.into())
    });
    assert_eq!(calls, replies);
    assert_eq!(result, Err(ReachabilityError::Refused));
}

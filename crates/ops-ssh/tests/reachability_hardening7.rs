//! Synthetic first hops and resolver replies only. No DNS, store or sockets.
use ops_ssh::{Profile, Reachability, ReachabilityError};
use std::{
    io::{self, ErrorKind},
    net::{Ipv4Addr, SocketAddr, SocketAddrV6},
    time::{Duration, Instant},
};

fn entry(name: &str, host: &str) -> Profile {
    serde_json::from_str(&format!(r#"{{"id":"first","name":"{name}","host":"{host}",
        "port":65535,"username":"","auth":"key"}}"#)).unwrap()
}

#[test]
fn prepend_marks_need_text_but_can_introduce_digits_at_the_byte_limit() {
    for mark in ('\u{0600}'..='\u{0605}').chain([
        '\u{06dd}', '\u{070f}', '\u{0890}', '\u{0891}', '\u{08e2}', '\u{110bd}', '\u{110cd}',
    ]) {
        let escaped: String = mark.encode_utf16(&mut [0; 2]).iter()
            .map(|unit| format!(r"\u{unit:04x}")).collect();
        for name in [mark.to_string(), format!(r" \u200d{escaped}\u2800")] {
            let first = entry(&name, "entry.invalid");
            assert_eq!(first.reachability_budget(Some(Duration::ZERO)).unwrap_err(),
                       "检测入口名称无效", "U+{:04X}", mark as u32);
        }
        let padding = " ".repeat(127 - mark.len_utf8());
        let name = format!("{padding}{escaped}7");
        let first = entry(&name, "entry.invalid");
        assert_eq!(first.name, format!("{padding}{mark}7"));
        assert_eq!(first.name.len(), 128);
        assert_eq!(first.reachability_budget(Some(Duration::ZERO)), Ok(Duration::ZERO));
        let over = entry(&format!("{name}8"), "entry.invalid");
        assert_eq!(over.reachability_budget(None).unwrap_err(), "检测入口名称无效");
    }
}

#[test]
fn c1_controls_at_byte_128_are_decoded_exactly_once() {
    for code in 0x80..=0x9f {
        let escape = format!(r"\u{code:04x}");
        let actual = entry(&format!("{}{escape}", "a".repeat(126)), "entry.invalid");
        assert_eq!(actual.name.len(), 128);
        assert_eq!(actual.reachability_budget(None).unwrap_err(), "检测入口名称无效");
        let literal = entry(&format!(r"{}\{escape}", "a".repeat(122)), "entry.invalid");
        assert_eq!(literal.name.len(), 128);
        assert!(literal.name.ends_with(&escape));
        assert!(literal.reachability_budget(None).is_ok());
    }
}

#[test]
fn escaped_ipv4_octets_validate_before_the_timeout_shortcut() {
    for index in 0..4 {
        let mut octets = ["192", "0", "2", "1"];
        for (raw, expected) in [
            (r"\u0032\u0035\u0035", Ok(Duration::ZERO)),
            (r"25\u0036", Err("请填写有效的目标 IPv4 地址")),
            (r"1844674407370955161\u0036", Err("请填写有效的目标 IPv4 地址")),
            (r"\u002d1", Err("请填写主机名或 IP 地址和有效端口 (1–65535)")),
        ] {
            octets[index] = raw;
            let first = entry("入口", &octets.join(r"\u002e"));
            let result = first.reachability_budget(Some(Duration::ZERO));
            assert_eq!(result.as_ref().copied().map_err(String::as_str), expected);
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
fn only_this_network_answers_are_equivalent_to_an_empty_resolution() {
    for ip in [Ipv4Addr::new(0, 0, 0, 1), Ipv4Addr::new(0, 255, 255, 255)] {
        let replies = [SocketAddr::from((ip, 1)), mapped(ip, 0), mapped(ip, u32::MAX)];
        let result = Reachability::probe_resolved(Ok(replies), deadline(), |_, _| {
            panic!("unexpected connection to IPv4 0/8")
        });
        assert_eq!(result, Err(ReachabilityError::Dns));
    }
}

#[test]
fn next_network_and_non_mapped_ipv6_suffixes_still_reach_the_connector() {
    let ip = Ipv4Addr::new(1, 0, 0, 0);
    let peers = [
        mapped(ip, 0),
        "[::0.0.0.2]:1".parse().unwrap(),
        "[64:ff9b::0.255.255.255]:1".parse().unwrap(),
    ];
    let mut calls = Vec::new();
    let result = Reachability::probe_resolved(Ok(peers), deadline(), |addr, _| {
        calls.push(*addr);
        Err(ErrorKind::ConnectionRefused.into())
    });
    assert_eq!(calls, peers);
    assert_eq!(result, Err(ReachabilityError::Refused));
}

#[test]
fn skipped_and_repeated_answers_cannot_replace_a_truncated_failure() {
    let ip = Ipv4Addr::new(192, 0, 2, 1);
    let first = SocketAddr::from((ip, u16::MAX));
    let last = "[2001:db8::1]:1".parse().unwrap();
    let skip = mapped(Ipv4Addr::new(0, 1, 2, 3), 1);
    let mut items = [first, last, mapped(ip, 0), skip, last, skip].into_iter().map(Some).chain([None]);
    let stream = std::iter::from_fn(|| items.next().expect("polled after end"));
    let mut calls = Vec::new();
    let result = Reachability::probe_resolved(Ok(stream), deadline(), |addr, _| {
        calls.push(*addr);
        if *addr == skip { return Ok(()); }
        if *addr == first { return Err(ErrorKind::ConnectionRefused.into()); }
        Err(io::Error::new(ErrorKind::UnexpectedEof, "超时\u{0085}\u{1b}["))
    });
    assert_eq!(calls, [first, last]);
    assert_eq!(result, Err(ReachabilityError::Other));
}

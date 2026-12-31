//! In-memory profiles, resolver answers and TCP outcomes. No sockets or store.
use ops_ssh::{Auth, Profile, Reachability, ReachabilityError};
use serde_json::json;
use std::{
    io::{self, ErrorKind},
    net::{SocketAddr, SocketAddrV6},
    time::{Duration, Instant},
};

const BAD_NAME: &str = "检测入口名称无效";
const BAD_ENDPOINT: &str = "请填写主机名或 IP 地址和有效端口 (1–65535)";
const BAD_IPV4: &str = "请填写有效的目标 IPv4 地址";

fn entry(name: &str, host: &str) -> Profile {
    serde_json::from_value(json!({
        "id": "first", "name": name, "host": host, "port": 65535,
        "auth": Auth::Password, "username": ""
    })).unwrap()
}

fn escaped_entry(name: &str) -> Profile {
    let wire = serde_json::to_string(&entry("PLACEHOLDER", "entry.invalid")).unwrap();
    let escapes: String = name.encode_utf16().map(|u| format!(r"\u{u:04x}")).collect();
    serde_json::from_str(&wire.replace("PLACEHOLDER", &escapes)).unwrap()
}

#[test]
fn hidden_controls_fail_even_as_escaped_surrogate_pairs_at_the_byte_limit() {
    for c in ('\u{17b4}'..='\u{17b5}').chain('\u{13430}'..='\u{1343f}') {
        let at_limit = format!("{}{c}", "a".repeat(128 - c.len_utf8()));
        for profile in [entry(&format!("入{c}口"), "entry.invalid"), escaped_entry(&at_limit)] {
            assert_eq!(profile.reachability_budget(Some(Duration::ZERO)).unwrap_err(),
                       BAD_NAME, "U+{:04X}", c as u32);
        }
    }
    for c in ['\u{17b3}', '\u{17b6}', '\u{1342f}', '\u{13440}'] {
        assert!(escaped_entry(&format!("入{c}口")).reachability_budget(None).is_ok());
    }
    assert!(entry(r"入口\u17b4", "entry.invalid").reachability_budget(None).is_ok());
}

const FILLERS: &str = "\u{115f}\u{1160}\u{3164}\u{ffa0}\u{2800}";

#[test]
fn fillers_cannot_supply_the_only_content_in_a_name() {
    for c in FILLERS.chars() {
        for name in [c.to_string(), format!(" \u{200d}{c}\u{e01ef}\u{3000}")] {
            assert_eq!(entry(&name, "entry.invalid").reachability_budget(None).unwrap_err(),
                       BAD_NAME, "U+{:04X}", c as u32);
        }
    }
    assert_eq!(escaped_entry(FILLERS).reachability_budget(None).unwrap_err(), BAD_NAME);
}

#[test]
fn fillers_with_text_count_towards_the_decoded_utf8_limit() {
    let name = format!("{}{FILLERS}\u{e01ef}!", "栖".repeat(36));
    assert_eq!(name.len(), 128);
    let first = escaped_entry(&name);
    assert_eq!(first.reachability_budget(None), Ok(Duration::from_secs(3)));
    assert_eq!(first.name, name);
    assert_eq!(escaped_entry(&format!("{name}!")).reachability_budget(None).unwrap_err(), BAD_NAME);
}

#[test]
fn duplicate_or_truncated_endpoint_fields_cannot_reuse_an_earlier_value() {
    let wire = serde_json::to_string(&entry("入口", "entry.invalid")).unwrap();
    for duplicate in [
        r#""h\u006fst":"entry.invalid""#, r#""h\u006fst":"other.invalid""#,
        r#""p\u006frt":65535"#, r#""p\u006frt":1"#,
    ] {
        let repeated = format!("{},{duplicate}}}", wire.strip_suffix('}').unwrap());
        assert!(serde_json::from_str::<Profile>(&repeated).is_err());
    }
    for fragment in [r"entry\u0", r"entry\ud83e"] {
        assert!(serde_json::from_str::<Profile>(&wire.replace("entry.invalid", fragment)).is_err());
    }
    for fragment in [r"entry\u0000", r"entry\u202e"] {
        let first: Profile = serde_json::from_str(&wire.replace("entry.invalid", fragment)).unwrap();
        assert_eq!(first.reachability_budget(None).unwrap_err(), BAD_ENDPOINT);
    }
}

#[test]
fn numeric_overflow_does_not_bypass_host_length_or_fall_back_to_dns() {
    let label = "9".repeat(63);
    let host = format!("{label}.{label}.{label}.0x{}", "f".repeat(59));
    assert_eq!(host.len(), 253);
    for numeric in [&host[..], "4294967295", "4294967296", "0xffffffff", "0x100000000"] {
        assert_eq!(entry("入口", numeric).reachability_budget(Some(Duration::ZERO)).unwrap_err(),
                   BAD_IPV4);
    }
    for invalid in [
        &format!("{host}f"), &format!("{label}0.0.2.1"), "192.0.2.-1", "-0.0.0.0",
        "::ffff:192.0.2.-1", "::ffff:192.0.2.4294967296", "2001:db8::-1", "2001:db8::10000",
    ] {
        assert_eq!(entry("入口", invalid).reachability_budget(None).unwrap_err(), BAD_ENDPOINT);
    }
}

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(10)
}

fn peer(port: u16, flow: u32) -> SocketAddr {
    SocketAddrV6::new("fe80::1".parse().unwrap(), port, flow, u32::MAX).into()
}

#[test]
fn only_unusable_answers_are_equivalent_to_empty_resolution() {
    let zero = SocketAddr::from(([192, 0, 2, 1], 0));
    let answers = [zero, peer(0, 0), zero, peer(0, u32::MAX)];
    let result = Reachability::probe_resolved(Ok(answers), deadline(), |_, _| {
        panic!("port zero reached the connector")
    });
    assert_eq!(result, Err(ReachabilityError::Dns));
}

#[test]
fn invalid_and_duplicate_answers_cannot_replace_the_last_distinct_failure() {
    let first = peer(u16::MAX, u32::MAX);
    let second = peer(1, u32::MAX);
    let answers = [peer(0, 0), first, second, peer(u16::MAX, 0), peer(0, 1)];
    let mut attempts = Vec::new();
    let result = Reachability::probe_resolved(Ok(answers), deadline(), |addr, _| {
        attempts.push(*addr);
        let kind = if *addr == second { ErrorKind::ConnectionRefused } else { ErrorKind::UnexpectedEof };
        Err(kind.into())
    });
    assert_eq!(attempts, [first, second]);
    assert_eq!(result, Err(ReachabilityError::Refused));
}

#[test]
fn an_empty_or_truncated_iterator_stops_at_its_first_end_marker() {
    for prefix in [None, Some(peer(1, 0))] {
        let mut answers = prefix.into_iter().map(Some).chain([None]);
        let stream = std::iter::from_fn(|| answers.next().expect("read after end of answers"));
        let result = Reachability::probe_resolved(Ok(stream), deadline(), |_, _| {
            Err(ErrorKind::UnexpectedEof.into())
        });
        let error = if prefix.is_some() { ReachabilityError::Other } else { ReachabilityError::Dns };
        assert_eq!(result, Err(error));
    }
}

#[test]
fn signed_os_errors_are_classified_by_source_without_narrowing() {
    for code in [i32::MIN, -65536, -1, 65536, i32::MAX] {
        let failure = || io::Error::from_raw_os_error(code);
        let dns: io::Result<[SocketAddr; 0]> = Err(failure());
        let result = Reachability::probe_resolved(dns, deadline(), |_, _| panic!("unexpected TCP"));
        assert_eq!(result, Err(ReachabilityError::Dns));
        let result = Reachability::probe_resolved(Ok([peer(1, 0)]), deadline(), |_, _| Err(failure()));
        assert_eq!(result, Err(ReachabilityError::Other));
    }
}

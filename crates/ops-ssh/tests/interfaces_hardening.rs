//! Synthetic iproute2 snapshots only. Exercise the same parser as the desktop.
use ops_ssh::NetworkInterface;
use serde_json::{json, Value};

const INVALID: &str = "网络接口数据格式异常或字段超限，请检查远端 iproute2 的 JSON 支持";

fn link(index: u32) -> Value {
    json!({
        "ifindex": index, "ifname": format!("net{index}"),
        "flags": ["BROADCAST", "NO-CARRIER", "UP"], "operstate": "DOWN",
        "link_type": "ether", "addr_info": []
    })
}

fn address(family: &str, local: &str, prefix: u8) -> Value {
    json!({"family": family, "local": local, "prefixlen": prefix})
}

#[track_caller]
fn decoded(snapshot: Value) -> Value {
    let rows = NetworkInterface::parse_output(&snapshot.to_string(), 0).unwrap();
    json!(rows)
}

#[track_caller]
fn invalid(output: &str) {
    assert_eq!(NetworkInterface::parse_output(output, 0).unwrap_err(), INVALID);
}

// Always put a valid interface first to check that failures are atomic.
#[track_caller]
fn invalid_second(second: &Value) {
    invalid(&json!([link(1), second]).to_string());
}

#[test]
fn only_a_complete_successful_json_array_can_be_empty() {
    for output in ["[]", " [\n ]\n"] {
        assert!(NetworkInterface::parse_output(output, 0).unwrap().is_empty());
    }
    for output in [
        "", " \n", "[", "null", "{}", "[null]", "[]\n[]", "[]\nwarning",
        "1: lo: <LOOPBACK,UP>\n    inet 127.0.0.1/8", "[\t]", "[]\r\n", "[]\0",
    ] {
        invalid(output);
    }
    for code in [1, 124, 126, 127, 255] {
        let error = NetworkInterface::parse_output("[]", code).unwrap_err();
        assert_eq!(NetworkInterface::parse_output("fake-diagnostic 192.0.2.1", code).unwrap_err(), error);
    }
}

#[test]
fn addressless_links_keep_snapshot_order_and_independent_states() {
    let mut other = link(2);
    other["flags"] = json!(["LOWER_UP"]);
    other["operstate"] = json!("UP");
    other["address"] = json!("02:aB:Cd:00:01:EF");
    assert_eq!(decoded(json!([other, link(1)])), json!([
        {"name":"net2","up":false,"operState":"UP","mac":"02:aB:Cd:00:01:EF","ipv4":[],"ipv6":[]},
        {"name":"net1","up":true,"operState":"DOWN","mac":null,"ipv4":[],"ipv6":[]}
    ]));
    other.as_object_mut().unwrap().remove("addr_info");
    invalid_second(&other);
    for (key, value) in [
        ("addr_info", Value::Null), ("addr_info", json!({})),
        ("operstate", json!("up")), ("flags", json!(["UP", "UP"])),
        ("flags", json!(["UNKNOWN"])), ("flags", json!("UP")),
    ] {
        let mut bad = link(2);
        bad[key] = value;
        invalid_second(&bad);
    }
}

#[test]
fn validates_the_whole_flag_array_without_inferring_up_from_other_fields() {
    let mut row = link(2);
    row["flags"] = json!([]);
    row["up"] = json!(true); // Unrelated metadata cannot set IFF_UP.
    for state in ["UP", "DOWN", "UNKNOWN", "NOTPRESENT", "LOWERLAYERDOWN", "TESTING", "DORMANT"] {
        row["operstate"] = json!(state);
        let rows = decoded(json!([row]));
        assert_eq!(rows[0]["up"], false);
        assert_eq!(rows[0]["operState"], state);
    }
    row["flags"] = json!(["UP", "LOWER_UP", "bad"]);
    invalid_second(&row);
    row["flags"] = json!(vec!["UP"; 32_768]);
    invalid_second(&row);
}

#[test]
fn preserves_spelling_order_and_duplicates_within_each_family() {
    let mut row = link(1);
    let longest = "2001:0db8:0000:0000:0000:0000:255.255.255.255";
    row["addr_info"] = json!([
        address("inet6", "2001:DB8::A", 0),
        address("inet", "192.0.2.1", 32),
        address("inet6", "::ffff:192.0.2.1", 128),
        address("inet", "198.51.100.1", 0),
        address("inet", "192.0.2.1", 32),
        address("inet6", longest, 64)
    ]);
    let result = decoded(json!([row]));
    assert_eq!(result[0]["ipv4"], json!(["192.0.2.1/32", "198.51.100.1/0", "192.0.2.1/32"]));
    assert_eq!(result[0]["ipv6"], json!(["2001:DB8::A/0", "::ffff:192.0.2.1/128", format!("{longest}/64")]));
}

#[test]
fn rejects_unknown_mismatched_or_malformed_addresses_after_a_good_one() {
    let mut row = link(2);
    for bad in [
        address("inet", "2001:db8::1", 24), address("inet6", "192.0.2.1", 24),
        address("inet", "::ffff:192.0.2.1", 24), address("inet4", "192.0.2.1", 24),
        address("INET6", "::1", 128), address("inet ", "192.0.2.1", 24),
        address("inet", "192.0.2.1/24", 24), address("inet", "192.0.2.256", 24),
        address("inet6", "fe80::1%net2", 64), address("inet6", "2001:db8:::2", 64),
        address("inet", "192.0.2.1", 33), address("inet6", "::1", 129),
        json!({"local":"192.0.2.1","prefixlen":24}),
        json!({"family":null,"local":"192.0.2.1","prefixlen":24}),
        json!({"family":"inet6","local":"::1","prefixlen":"64"}),
        json!({"family":"inet","local":"192.0.2.1","prefixlen":-1}),
        json!(["inet", "192.0.2.1", 24]),
    ] {
        row["addr_info"] = json!([address("inet", "192.0.2.2", 24), bad]);
        invalid_second(&row);
    }
}

#[test]
fn hides_non_mac_link_addresses_and_checks_their_formats() {
    let mut row = link(2);
    for (kind, value) in [
        ("loopback", "00:00:00:00:00:00".to_owned()),
        ("ipip", "192.0.2.1".to_owned()),
        ("gre6", "2001:db8::2".to_owned()),
        ("infiniband", ["ab"; 20].join(":")),
    ] {
        row["link_type"] = json!(kind);
        row["address"] = json!(value);
        assert_eq!(decoded(json!([row]))[0]["mac"], Value::Null);
    }
    row["link_type"] = json!("infiniband");
    for bad in ["192.0.2.1", "2001:db8::1", &["01"; 19].join(":")] {
        row["address"] = json!(bad);
        invalid_second(&row);
    }
}

#[test]
fn ethernet_requires_six_colon_separated_ascii_hex_pairs_if_present() {
    let mut row = link(2);
    for bad in [
        Value::Null, json!(1), json!(""), json!("02-00-00-00-00-01"),
        json!("0200.0000.0001"), json!("2:000:00:00:00:01"), json!("02:00:00:00:00:fg"),
        json!("02:00:00:00:00:01 "), json!("02:00:00:00:00:01:02"),
        json!("02:00:00:00:00"), json!("02:00:00:00:00:é"), json!("2001:db8::1"),
    ] {
        row["address"] = bad;
        invalid_second(&row);
    }
}

#[test]
fn interface_names_preserve_punctuation_and_use_a_utf8_byte_limit() {
    let mut row = link(2);
    for name in ["eth0.42", "veth-0@if7", "br_0+1", "网卡,1", "网网网网网"] {
        row["ifname"] = json!(name);
        assert_eq!(decoded(json!([row]))[0]["name"], name);
    }
    for name in [
        "", ".", "..", "e/0", "e:0", " eth0", "eth0 ", "e\u{a0}0", "网网网网网a",
    ] {
        row["ifname"] = json!(name);
        invalid_second(&row);
    }
}

#[test]
fn decoded_names_and_positive_indexes_must_each_be_unique() {
    let mut row = link(2);
    row["ifname"] = json!("Net1");
    assert_eq!(decoded(json!([link(1), row])).as_array().unwrap().len(), 2);
    let batch = json!([link(1), row]).to_string();
    invalid(&batch.replace("Net1", r"net\u0031"));
    for index in [json!(0), json!(1), json!(-1), json!("2"), json!(2.5)] {
        row["ifindex"] = index;
        invalid_second(&row);
    }
    invalid_second(&link(1));
}

#[test]
fn rejects_duplicate_json_keys_even_when_escaped_or_discarded() {
    let mut row = link(2);
    row["addr_info"] = json!([address("inet6", "::1", 128)]);
    let batch = json!([link(1), row]).to_string();
    for (needle, replacement) in [
        (r#""ifname":"net2""#, r#""ifname":"net2","if\u006eame":"net2""#),
        (r#""family":"inet6""#, r#""family":"bad","family":"inet6""#),
        (r#""local":"::1""#, r#""local":"::1","extra":{"key":1,"k\u0065y":2}"#),
    ] {
        invalid(&batch.replace(needle, replacement));
    }
}

#[test]
fn controls_are_invalid_in_names_and_discarded_metadata_after_json_decoding() {
    let mut row = link(2);
    row["addr_info"] = json!([address("inet", "192.0.2.2", 24)]);
    for c in [
        '\0', '\t', '\n', '\r', '\u{1b}', '\u{7f}', '\u{85}', '\u{061c}', '\u{200f}',
        '\u{2028}', '\u{2029}', '\u{202e}', '\u{2067}', '\u{200b}', '\u{200c}',
        '\u{200d}', '\u{2060}', '\u{feff}',
    ] {
        let name = format!("net{c}2");
        let mut bad = row.clone();
        bad["ifname"] = json!(name);
        invalid_second(&bad);
        bad = row.clone();
        bad["addr_info"][0]["extra"] = json!([{"label": name}]);
        invalid_second(&bad);
        bad["addr_info"][0]["extra"] = json!([{(name): "ok"}]);
        invalid_second(&bad);
    }
    let batch = json!([link(1), row]).to_string();
    invalid(&batch.replace("net2", r"net\u200b2"));
    invalid(&batch.replace("192.0.2.2", r"192.0.\u001b2.2"));
}

#[test]
fn compact_json_uses_the_full_snapshot_budget_in_bytes() {
    const MAX: usize = 512 * 1024;
    let mut row = link(1);
    row["ifname"] = json!("网卡0");
    let mut line = json!([row]).to_string();
    line.push_str(&" ".repeat(MAX - line.len()));
    assert_eq!(NetworkInterface::parse_output(&line, 0).unwrap().len(), 1);
    line.push(' ');
    assert!(NetworkInterface::parse_output(&line, 0).unwrap_err().contains("512 KiB"));
}

#[test]
fn nested_metadata_keys_and_values_are_limited_independently() {
    let mut row = link(2);
    let exact = "网".repeat(85) + "a";
    row["extra"] = json!([{(exact.clone()): exact}]);
    assert_eq!(decoded(json!([row])), decoded(json!([link(2)])));
    let over = exact + "b";
    for bad in [json!({(over.clone()): 1}), json!({"key": over}), json!("x".repeat(64 * 1024))] {
        row["extra"] = json!([bad]);
        invalid_second(&row);
    }
}

#[test]
fn address_quota_is_shared_between_families_but_local_to_each_link() {
    let mut links = [link(1), link(2)];
    for row in &mut links {
        row["addr_info"] = Value::Array((0..64).flat_map(|_| [
            address("inet", "192.0.2.1", 24), address("inet6", "2001:db8::1", 64),
        ]).collect());
    }
    let rows = decoded(json!(links));
    assert_eq!(rows.as_array().unwrap().len(), 2);
    for row in rows.as_array().unwrap() {
        assert_eq!(row["ipv4"].as_array().unwrap().len(), 64);
        assert_eq!(row["ipv6"].as_array().unwrap().len(), 64);
    }
    links[1]["addr_info"].as_array_mut().unwrap().push(address("inet", "192.0.2.2", 24));
    assert!(NetworkInterface::parse_output(&json!(links).to_string(), 0).unwrap_err().contains("128"));
}

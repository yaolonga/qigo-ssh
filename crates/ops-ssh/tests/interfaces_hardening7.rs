//! Only in-memory iproute2 output. Preserve escapes, duplicate keys and number spellings.
use ops_ssh::NetworkInterface;
use serde_json::{json, Value};

const INVALID: &str = "网络接口数据格式异常或字段超限，请检查远端 iproute2 的 JSON 支持";
const REFERENCES: [&str; 2] = ["link", "master"];
const COUNTS: [&str; 2] = ["promiscuity", "allmulti"];

// Put the fields on the last link so errors must invalidate the entire reply.
fn dump(fields: &str) -> String {
    format!(r#"[
        {{"ifindex":1,"ifname":"net1","flags":[],"operstate":"DOWN","link_type":"none","addr_info":[]}},
        {{"ifindex":2,"ifname":"net2","flags":["PROMISC","ALLMULTI"],"operstate":"UP","link_type":"ether",
         "addr_info":[{{"family":"inet","local":"192.0.2.2","prefixlen":24}}]{fields}}}
    ]"#)
}

#[track_caller]
fn decoded(output: &str) -> Value {
    json!(NetworkInterface::parse_output(output, 0).unwrap())
}

#[track_caller]
fn invalid(output: &str) {
    assert_eq!(NetworkInterface::parse_output(output, 0).unwrap_err(), INVALID);
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|unit| format!(r"\u{unit:04x}")).collect()
}

#[test]
fn noncharacters_fail_in_literal_names_and_escaped_aliases_on_every_plane() {
    let ends = (0..=16).flat_map(|plane| [0xfffe, 0xffff].map(|lo| (plane << 16) | lo));
    let base = dump("");
    for cp in (0xfdd0..=0xfdef).chain(ends) {
        let c = char::from_u32(cp).unwrap();
        invalid(&base.replace("net2", &format!("net{c}1")));
        invalid(&dump(&format!(r#","altnames":["{}"]"#, escaped(c))));
    }
}

#[test]
fn noncharacters_fail_in_discarded_text_keys_and_counters() {
    for c in ['\u{fdd0}', '\u{fdef}', '\u{ffff}', '\u{1fffe}', '\u{10ffff}'] {
        for text in [c.to_string(), escaped(c)] {
            invalid(&dump(&format!(r#","ifalias":"a{text}b""#)));
            invalid(&dump(&format!(r#","nested":[{{"k{text}":0}}]"#)));
            invalid(&dump(&format!(r#","nested":[{{"k":"x{text}"}}]"#)));
            invalid(&dump(&format!(r#","stats64":{{"rx":{{"b{text}ytes":1}}}}"#)));
            invalid(&dump("").replace(r#""prefixlen":24"#,
                &format!(r#""prefixlen":24,"label":"net{text}2""#)));
        }
    }
}

#[test]
fn nearby_scalars_and_literal_backslashes_survive_one_decode() {
    for c in ['\u{fdcf}', '\u{fdf0}', '\u{fffd}', '\u{1fffd}', '\u{10fffd}'] {
        let reply = dump(r#","master":"a\\uffff""#)
            .replace("net2", &format!(r"网{}\\ufdd0", escaped(c)));
        assert_eq!(decoded(&reply)[1]["name"], format!("网{c}\\ufdd0"));
    }
}

#[test]
fn references_can_repeat_and_do_not_declare_names_or_change_admin_state() {
    let expected = json!([
        {"name":"net1","up":false,"operState":"DOWN","mac":null,"ipv4":[],"ipv6":[]},
        {"name":"net2","up":false,"operState":"UP","mac":null,"ipv4":["192.0.2.2/24"],"ipv6":[]}
    ]);
    let reply = dump(r#","master":"br0","link":"net\u0031","promiscuity":7,"allmulti":2"#)
        .replacen(r#""net1""#, r#""net1","master":"br0","link":"if123""#, 1);
    assert_eq!(decoded(&reply), expected);
    // The first link may refer to a name or alternative name declared later.
    let forward = dump(r#","altnames":["lower2"]"#)
        .replacen(r#""net1""#, r#""net1","master":"net2","link":"lower2""#, 1);
    assert_eq!(decoded(&forward), expected);
}

#[test]
fn reference_names_use_decoded_ifname_bytes() {
    let expected = decoded(&dump(""));
    for key in REFERENCES {
        for name in ["网🚀🚀🚀", r"\u7f51\ud83d\ude80\ud83d\ude80\ud83d\ude80"] {
            let exact = format!(r#","{key}":"{name}""#);
            assert_eq!(serde_json::from_str::<String>(&format!(r#""{name}""#)).unwrap().len(), 15);
            assert_eq!(decoded(&dump(&exact)), expected);
            invalid(&dump(&format!(r#","{key}":"{name}a""#)));
        }
        invalid(&dump(&format!(r#","{key}":"{}""#, "x".repeat(128 * 1024))));
    }
}

#[test]
fn references_require_names_and_reject_decoded_controls() {
    for key in REFERENCES {
        for name in ["", ".", "..", "a b", r"a\u3000b", r"a\/b", r"a\u003ab", r"\u2800\ufe0f",
                     r"a\u0000b", r"a\u009fb", r"a\u202eb", r"a\u2065b", r"a\udbff\udfffb"] {
            invalid(&dump(&format!(r#","{key}":"{name}""#)));
        }
        for value in ["null", "false", "0", "[]", "{}"] {
            invalid(&dump(&format!(r#","{key}":{value}"#)));
        }
    }
}

#[test]
fn optional_mode_counts_accept_the_full_unsigned_range() {
    let expected = decoded(&dump(""));
    for key in COUNTS {
        for value in [0, 1, 65536, u32::MAX] {
            assert_eq!(decoded(&dump(&format!(r#","{key}":{value}"#))), expected);
        }
    }
}

#[test]
fn mode_counts_cannot_wrap_round_or_underflow() {
    for key in COUNTS {
        for value in ["4294967296", "18446744073709551616", "-1", "-0", "-4294967296",
                      "4294967295.00000001", "1.0", "1e0", "1e-9999"] {
            invalid(&dump(&format!(r#","{key}":{value}"#)));
        }
    }
}

#[test]
fn escaped_mode_counts_reject_coercion() {
    for key in [r"pr\u006fmiscuity", r"allm\u0075lti"] {
        for value in [r#""0""#, "true", "null", "[]", "{}"] {
            invalid(&dump(&format!(r#","{key}":{value}"#)));
        }
    }
}

#[test]
fn decoded_keys_are_unique_per_object_and_checks_are_link_local() {
    for fields in [
        r#","link":"net1","l\u0069nk":"net1""#,
        r#","master":"br0","mast\u0065r":"br1""#,
        r#","promiscuity":0,"pr\u006fmiscuity":0"#,
        r#","allmulti":1,"allm\u0075lti":2"#,
    ] {
        invalid(&dump(fields));
    }
    let fields = r#""link":null,"master":true,"promiscuity":-1,"allmulti":"extra""#;
    let nested = dump(&format!(r#","extra":{{{fields}}}"#))
        .replace(r#""prefixlen":24"#, &format!(r#""prefixlen":24,{fields}"#));
    assert_eq!(decoded(&nested), decoded(&dump("")));
}

#[test]
fn truncated_last_reference_or_count_invalidates_both_links() {
    let fields = r#","mast\u0065r":"桥\ud83d\ude80","allmulti":4294967295"#;
    let reply = dump(fields);
    assert_eq!(decoded(&reply), decoded(&dump("")));
    let start = reply.find(fields).unwrap();
    for (offset, _) in fields.char_indices() {
        invalid(&reply[..start + offset]);
    }
    for broken in [r"\ud83d", r"\ud83d\ude8", r"\ude80", r"\u0"] {
        invalid(&reply.replace(r"\ud83d\ude80", broken));
    }
    for broken in ["-", "0.", "4294967295e-"] {
        invalid(&reply.replace("4294967295", broken));
    }
}

#[test]
fn noncharacter_padding_cannot_supply_an_empty_reply_at_the_byte_limit() {
    const LIMIT: usize = 512 * 1024;
    let marker = "\u{10ffff}";
    invalid(marker);
    invalid(&format!("[{marker}]"));
    invalid(&format!("{marker}[]"));
    let exact = "[]".to_owned() + &" ".repeat(LIMIT - 2 - marker.len());
    assert_eq!(decoded(&format!("{exact}    ")), json!([]));
    let bad = exact + marker;
    assert_eq!(bad.len(), LIMIT);
    invalid(&bad);
    assert_eq!(NetworkInterface::parse_output(&(bad + "\n"), 0).unwrap_err(),
        "网络接口列表超过 512 KiB 限制");
}

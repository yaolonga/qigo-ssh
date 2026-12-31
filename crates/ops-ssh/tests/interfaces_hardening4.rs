//! Synthetic iproute2 output. Raw JSON preserves duplicate keys and number spellings.
use ops_ssh::NetworkInterface;
use serde_json::{json, Value};

const INVALID: &str = "网络接口数据格式异常或字段超限，请检查远端 iproute2 的 JSON 支持";
const MAX_OUTPUT: usize = 512 * 1024;

// Add comma-prefixed fields to the second link and its last address.
fn dump(link: &str, addr: &str) -> String {
    format!(r#"[
        {{"ifindex":1,"ifname":"net1","flags":[],"operstate":"UNKNOWN","link_type":"none","addr_info":[]}},
        {{"ifindex":2,"ifname":"net2","flags":["UP"],"operstate":"UP","link_type":"ether"{link},
         "addr_info":[{{"family":"inet","local":"192.0.2.1","prefixlen":24}},
                      {{"family":"inet6","local":"2001:db8::1","prefixlen":64{addr}}}]}}
    ]"#)
}

fn aliases(value: &str) -> String {
    dump(&format!(r#","altnames":{value}"#), "")
}

#[track_caller]
fn decoded(output: &str) -> Value {
    json!(NetworkInterface::parse_output(output, 0).unwrap())
}

#[track_caller]
fn invalid(output: &str) {
    assert_eq!(NetworkInterface::parse_output(output, 0).unwrap_err(), INVALID);
}

#[test]
fn alternate_names_are_optional_and_stay_out_of_the_display() {
    let expected = decoded(&dump("", ""));
    for value in [r#"[]"#, r#"["Net1","NET1","网卡.2","eth0-physical-01"]"#] {
        assert_eq!(decoded(&aliases(value)), expected);
    }
    // A similarly named field under an address is still opaque metadata.
    assert_eq!(decoded(&dump("", r#","altnames":null"#)), expected);
}

#[test]
fn a_malformed_last_alias_invalidates_both_links() {
    for value in [
        "null", "false", "0", r#""name""#, "{}", r#"["ok",null]"#, r#"["ok",[]]"#,
        r#"["ok",""]"#, r#"["ok","."]"#, r#"["ok",".."]"#, r#"["ok","dev:1"]"#,
        r#"["ok","dev\/1"]"#, r#"["ok","dev\u30001"]"#, r#"["ok","dev\u001b1"]"#,
    ] {
        invalid(&aliases(value));
    }
}

#[test]
fn decoded_aliases_share_one_namespace_with_earlier_and_later_primary_names() {
    for value in [r#"["net\u0031"]"#, r#"["net2"]"#, r#"["网","ok","\u7f51"]"#] {
        invalid(&aliases(value));
    }
    for value in [r#"["net2"]"#, r#"["a\u0031"]"#] {
        let output = aliases(r#"["a1"]"#).replace(
            r#""ifindex":1"#, &format!(r#""ifindex":1,"altnames":{value}"#),
        );
        invalid(&output);
    }
    invalid(&dump(r#","altnames":[],"altnam\u0065s":[]"#, ""));
}

#[test]
fn aliases_and_shared_link_references_do_not_use_interface_slots() {
    let links: Vec<_> = (1..=1024).map(|index| json!({
        "ifindex":index, "ifname":format!("n{index}"), "link_index":12345,
        "flags":[], "operstate":"DOWN", "link_type":"none", "addr_info":[],
        "altnames":[format!("alt{index}")]
    })).collect();
    let output = serde_json::to_string(&links).unwrap();
    let rows = decoded(&output);
    assert_eq!(rows.as_array().unwrap().len(), 1024);
    assert_eq!(rows[1023]["name"], "n1024");
    invalid(&output.replace("alt1024", r"alt\u0031"));
}

#[test]
fn alternate_name_limit_counts_decoded_utf8_without_the_terminator() {
    let exact = r"\ud83d\ude80".repeat(31) + "abc";
    let name: String = serde_json::from_str(&format!(r#""{exact}""#)).unwrap();
    assert_eq!(name.len(), 127);
    for spelling in [exact, name] {
        assert_eq!(decoded(&aliases(&format!(r#"["{spelling}"]"#))), decoded(&dump("", "")));
        invalid(&aliases(&format!(r#"["{spelling}x"]"#)));
    }
    invalid(&aliases(&format!(r#"["ok","{}"]"#, "a".repeat(128 * 1024))));
}

#[test]
fn format_controls_cannot_hide_in_names_or_discarded_fields() {
    for code in (0x17b4..=0x17b5).chain(0x13430..=0x1343f) {
        let ch = char::from_u32(code).unwrap();
        let escaped: String = ch.encode_utf16(&mut [0; 2]).iter()
            .map(|unit| format!(r"\u{unit:04x}")).collect();
        for text in [ch.to_string(), escaped] {
            invalid(&dump("", "").replace("net2", &format!("net{text}1")));
            invalid(&aliases(&format!(r#"["net{text}1"]"#)));
            invalid(&dump(&format!(r#","stats":{{"tx":{{"b{text}ytes":1}}}}"#), ""));
            invalid(&dump("", &format!(r#","other":[{{"m{text}etric":0}}]"#)));
            invalid(&dump("", &format!(r#","other":[{{"label":"x{text}y"}}]"#)));
        }
    }
    for ch in ['\u{17b3}', '\u{17b6}', '\u{1342f}', '\u{13440}'] {
        let name = format!("net{ch}");
        assert_eq!(decoded(&dump("", "").replace("net2", &name))[1]["name"], name);
    }
}

#[test]
fn variation_selectors_need_other_name_content() {
    let selectors = (0x180b..=0x180d).chain([0x180f]).chain(0xfe00..=0xfe0f)
        .chain(0xe0100..=0xe01ef);
    for code in selectors {
        let ch = char::from_u32(code).unwrap();
        invalid(&dump("", "").replace("net2", &ch.to_string()));
        invalid(&aliases(&format!(r#"["\ufe0f{ch}"]"#)));
        let name = format!("网{ch}");
        assert_eq!(decoded(&dump("", "").replace("net2", &name))[1]["name"], name);
    }
    let literal = aliases(r#"["eth\ufe0f","port\\u17b4"]"#);
    assert_eq!(decoded(&literal), decoded(&dump("", "")));
}

#[test]
fn link_reference_and_route_metric_are_scoped_and_preserve_the_wire_shape() {
    let expected = decoded(&dump("", ""));
    for value in [0, 1, u32::MAX] {
        let link = format!(r#","link_index":{value}"#);
        let metric = format!(r#","metric":{value}"#);
        let output = dump(&link, &metric)
            .replace(r#""prefixlen":24"#, &format!(r#""prefixlen":24{metric}"#));
        assert_eq!(decoded(&output), expected);
    }
    let other = dump(r#","metric":-1,"other":{"link_index":null}"#, r#","link_index":-1"#);
    assert_eq!(decoded(&other), expected);
}

#[test]
fn link_reference_and_metric_reject_negative_overflow_and_coercions() {
    for value in [
        "-1", "-0", "4294967296", "18446744073709551616", "1.0", "0.5", "1e-9999",
        r#""1""#, "true", "null", "[]", "{}",
    ] {
        invalid(&dump(&format!(r#","link_ind\u0065x":{value}"#), ""));
        invalid(&dump("", &format!(r#","metr\u0069c":{value}"#)));
    }
    invalid(&dump(r#","link_index":1,"link\u005findex":2"#, ""));
    invalid(&dump("", r#","metric":1,"metri\u0063":1"#));
}

#[test]
fn escaped_link_type_and_local_address_use_decoded_byte_limits() {
    // A 33rd ASCII letter isolates the length check from the character check.
    let kind = r"\u0061".repeat(32);
    let local = "2001:0db8:0000:0000:0000:0000:255.255.255.255";
    assert_eq!(local.len(), 45);
    let escaped = local.replace(':', r"\u003a");
    let output = dump("", "").replace("ether", &kind).replace("2001:db8::1", &escaped);
    assert_eq!(decoded(&output)[1]["ipv6"], json!([format!("{local}/64")]));
    invalid(&output.replace(&kind, &format!("{kind}a")));
    invalid(&output.replace(&escaped, &format!("{escaped}0")));
}

#[test]
fn only_a_closed_empty_array_succeeds_at_the_last_allowed_byte() {
    let blank = "\n".repeat(MAX_OUTPUT);
    invalid(&blank);
    let open = format!("[{}", &blank[1..]);
    invalid(&open);
    assert_eq!(decoded(&format!("{}]", &open[..MAX_OUTPUT - 1])), json!([]));
    let over = open + "]";
    assert_eq!(over.len(), MAX_OUTPUT + 1);
    assert_eq!(NetworkInterface::parse_output(&over, 0).unwrap_err(), "网络接口列表超过 512 KiB 限制");
}

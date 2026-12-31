//! In-memory iproute2 replies. Keep duplicate keys, escapes and numbers verbatim.
use ops_ssh::NetworkInterface;
use serde_json::{json, Value};

const INVALID: &str = "网络接口数据格式异常或字段超限，请检查远端 iproute2 的 JSON 支持";
const MTU_LIMITS: [&str; 2] = ["min_mtu", "max_mtu"];

// Insert comma-prefixed fields after a valid first link.
fn dump(fields: &str) -> String {
    format!(r#"[
        {{"ifindex":1,"ifname":"net1","flags":[],"operstate":"DOWN","link_type":"none","addr_info":[]}},
        {{"ifindex":2,"ifname":"net2","flags":["UP"],"operstate":"UP","link_type":"ether"{fields},
         "addr_info":[{{"family":"inet","local":"192.0.2.2","prefixlen":24}}]}}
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

fn escaped(ch: char) -> String {
    ch.encode_utf16(&mut [0; 2]).iter().map(|unit| format!(r"\u{unit:04x}")).collect()
}

#[test]
fn reserved_ignorables_and_shorthand_controls_cannot_distinguish_names() {
    let codes = [0x2065].into_iter().chain(0xfff0..=0xfff8).chain(0x1bca0..=0x1bca3)
        .chain([0xe0000]).chain(0xe0002..=0xe001f).chain(0xe0080..=0xe00ff)
        .chain(0xe01f0..=0xe0fff);
    let base = dump("");
    for code in codes {
        let ch = char::from_u32(code).unwrap();
        invalid(&base.replace("net2", &format!("net{ch}1")));
        invalid(&dump(&format!(r#","altnames":["net{}1"]"#, escaped(ch))));
    }
}

#[test]
fn invisible_characters_in_discarded_fields_are_checked_after_decoding() {
    for ch in ['\u{2065}', '\u{fff8}', '\u{1bca0}', '\u{1bca3}', '\u{e0000}',
               '\u{e001f}', '\u{e0080}', '\u{e00ff}', '\u{e01f0}', '\u{e0fff}'] {
        for text in [ch.to_string(), escaped(ch)] {
            invalid(&dump(&format!(r#","min{text}_mtu":0"#)));
            invalid(&dump(&format!(r#","stats64":{{"rx":{{"by{text}tes":1}}}}"#)));
            invalid(&dump(&format!(r#","nested":[{{"note":"x{text}y"}}]"#)));
            invalid(&dump(&format!(r#","ifalias":"a{text}b""#)));
            invalid(&dump("").replace(r#""prefixlen":24"#,
                &format!(r#""prefixlen":24,"label":"net{text}2""#)));
        }
    }
}

#[test]
fn adjacent_characters_and_supplementary_selectors_with_text_survive() {
    for ch in ['\u{ffef}', '\u{1bc9f}', '\u{1bca4}', '\u{e0100}', '\u{e01ef}', '\u{e1000}'] {
        let reply = dump(&format!(r#","altnames":["a{ch}"],"ifalias":"b{ch}""#))
            .replace("net2", &format!("网{}", escaped(ch)));
        assert_eq!(decoded(&reply)[1]["name"], format!("网{ch}"));
    }
}

#[test]
fn ifalias_descriptions_can_repeat_and_share_interface_names() {
    let expected = decoded(&dump(""));
    for value in ["", "net1", "uplink / 网卡:2", r"literal \\u2065"] {
        let field = format!(r#","ifalias":"{value}""#);
        let reply = dump(&field).replacen(r#""net1""#, &format!(r#""net1"{field}"#), 1);
        assert_eq!(decoded(&reply), expected);
    }
    let nested = dump(r#","extra":{"ifalias":false}"#)
        .replace(r#""prefixlen":24"#, r#""prefixlen":24,"ifalias":null"#);
    assert_eq!(decoded(&nested), expected);
}

#[test]
fn ifalias_uses_decoded_bytes_and_reserves_the_terminator() {
    let expected = decoded(&dump(""));
    for text in ["🚀".repeat(63) + "网", r"\ud83d\ude80".repeat(63) + r"\u7f51"] {
        let value = format!(r#""{text}""#);
        assert_eq!(serde_json::from_str::<String>(&value).unwrap().len(), 255);
        assert_eq!(decoded(&dump(&format!(r#","ifalias":{value}"#))), expected);
        invalid(&dump(&format!(r#","ifalias":"{text}x""#)));
    }
    invalid(&dump(&format!(r#","ifalias":"{}""#, "x".repeat(128 * 1024))));
}

#[test]
fn ifalias_rejects_other_types_controls_and_duplicate_decoded_keys() {
    for value in ["null", "true", "1", "[]", "{}", r#""a\u0000b""#, r#""a\u009bb""#,
                  r#""a\u202eb""#, r#""a\u2065b""#] {
        invalid(&dump(&format!(r#","if\u0061lias":{value}"#)));
    }
    invalid(&dump(r#","ifalias":"ok","if\u0061lias":"ok""#));
}

#[test]
fn optional_mtu_limits_are_unsigned_link_attributes() {
    let expected = decoded(&dump(""));
    for key in MTU_LIMITS {
        for n in [0, 1, 65536, u32::MAX] {
            assert_eq!(decoded(&dump(&format!(r#","{key}":{n}"#))), expected);
        }
    }
    let reply = dump(r#","mtu":1500,"min_mtu":0,"max_mtu":4294967295,"extra":{"min_mtu":null}"#)
        .replace(r#""prefixlen":24"#, r#""prefixlen":24,"min_mtu":-1,"max_mtu":false"#);
    assert_eq!(decoded(&reply), expected);
}

#[test]
fn mtu_limits_cannot_overflow_underflow_or_round_to_integers() {
    for key in MTU_LIMITS {
        for n in ["-1", "-0", "-4294967296", "4294967296", "18446744073709551616",
                  "4294967295.00000001", "1.0", "1e0", "1e-9999"] {
            invalid(&dump(&format!(r#","{key}":{n}"#)));
        }
    }
}

#[test]
fn mtu_limits_reject_coercions_and_duplicate_decoded_keys() {
    for key in MTU_LIMITS {
        let escaped_key = key.replace('_', r"\u005f");
        for value in [r#""1""#, "false", "null", "[]", "{}"] {
            invalid(&dump(&format!(r#","{escaped_key}":{value}"#)));
        }
        invalid(&dump(&format!(r#","{key}":0,"{escaped_key}":0"#)));
    }
}

#[test]
fn truncated_descriptions_and_limits_invalidate_the_first_link_too() {
    let fields = r#","ifalias":"网\ud83d\ude80","max_mtu":4294967295"#;
    let reply = dump(fields);
    assert_eq!(decoded(&reply), decoded(&dump("")));
    let start = reply.find(fields).unwrap();
    for (offset, _) in fields.char_indices() {
        invalid(&reply[..start + offset]);
    }
    // A damaged field still fails if the rest of the JSON arrived intact.
    for tail in [r"\", r"\ud83", r"\ud83d", r"\ud83d\ude8", r"\ude80"] {
        invalid(&reply.replace(r"\ud83d\ude80", tail));
    }
    for tail in ["-", "4294967295.", "4294967295e+"] {
        invalid(&reply.replace("4294967295", tail));
    }
}

#[test]
fn invisible_padding_cannot_turn_empty_output_into_an_empty_snapshot() {
    let empty = "[\n ]";
    assert_eq!(decoded(empty), json!([]));
    for text in ["\u{2065}", "\u{fff0}", "\u{1bca2}", "\u{e0002}", "\u{e0fff}", "\u{2007}"] {
        invalid(text);
        invalid(&format!("{text}{empty}"));
        invalid(&format!("[{text}]"));
        invalid(&format!("{empty}\n{text}"));
    }
}

#[test]
fn a_single_extra_escape_byte_crosses_the_wire_limit_without_changing_ifalias() {
    const LIMIT: usize = 512 * 1024;
    let fields = format!(r#","ifalias":"网/{}","min_mtu":0,"max_mtu":4294967295"#, "x".repeat(251));
    let reply = dump(&fields);
    let exact = " ".repeat(LIMIT - reply.len()) + &reply;
    let over = exact.replace('/', r"\/");
    assert_eq!((exact.len(), over.len()), (LIMIT, LIMIT + 1));
    assert_eq!(decoded(&exact), decoded(&over[1..]));
    assert_eq!(NetworkInterface::parse_output(&over, 0).unwrap_err(), "网络接口列表超过 512 KiB 限制");
}

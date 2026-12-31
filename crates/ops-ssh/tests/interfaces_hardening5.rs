//! In-memory iproute2 replies. Keep escapes, duplicate keys and numbers verbatim.
use ops_ssh::NetworkInterface;
use serde_json::{json, Value};

const INVALID: &str = "网络接口数据格式异常或字段超限，请检查远端 iproute2 的 JSON 支持";
const FILLERS: [char; 5] = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{2800}'];
const QUEUES: [&str; 2] = ["num_rx_queues", "num_tx_queues"];

// Insert comma-prefixed fields on the last link and its last address.
fn dump(link: &str, addr: &str) -> String {
    format!(r#"[
        {{"ifindex":1,"ifname":"net1","flags":[],"operstate":"DOWN","link_type":"none","addr_info":[]}},
        {{"ifindex":2,"ifname":"net2","flags":["UP"],"operstate":"UP","link_type":"ether"{link},
         "addr_info":[{{"family":"inet","local":"192.0.2.2","prefixlen":24,"label":"net2:1"}},
                      {{"family":"inet","local":"192.0.2.2","prefixlen":24{addr}}}]}}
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

fn label(value: &str) -> String {
    dump("", &format!(r#","label":{value}"#))
}

#[test]
fn fillers_and_selectors_alone_cannot_supply_a_primary_or_alternative_name() {
    for ch in FILLERS {
        let escape = format!(r"\u{:04x}", ch as u32);
        for name in [ch.to_string(), escape.clone(), format!(r"\ufe0f{escape}\udb40\udd00")] {
            invalid(&dump("", "").replace(r#""net2""#, &format!(r#""{name}""#)));
            invalid(&dump(&format!(r#","altnames":["ok","{name}"]"#), ""));
        }
    }
    let all: String = FILLERS.into_iter().collect();
    assert_eq!(all.len(), 15);
    invalid(&dump("", "").replace(r#""net2""#, &format!(r#""{all}""#)));
}

#[test]
fn fillers_with_text_count_toward_length_and_decoded_identity() {
    for ch in FILLERS {
        let escaped = format!(r"\u{:04x}", ch as u32);
        let name = format!("net{}", ch.to_string().repeat(4));
        let encoded = format!("net{}", escaped.repeat(4));
        assert_eq!(name.len(), 15);
        let output = dump(r#","altnames":["net"]"#, "").replacen("net2", &encoded, 1);
        assert_eq!(decoded(&output)[1]["name"], name);
        invalid(&output.replace(&encoded, &format!("{encoded}a")));
        let aliases = dump(&format!(r#","altnames":["net","{name}"]"#), "");
        assert_eq!(decoded(&aliases), decoded(&dump("", "")));
        invalid(&aliases.replacen("net2", &encoded, 1));
    }
}

#[test]
fn address_labels_are_local_and_do_not_consume_interface_names() {
    let expected = decoded(&dump("", ""));
    assert_eq!(expected[1]["ipv4"], json!(["192.0.2.2/24", "192.0.2.2/24"]));
    for value in [r#""""#, r#""net1""#, r#""net2\u003a1""#, r#""网卡:2""#] {
        assert_eq!(decoded(&label(value)), expected);
    }
    let other = dump(r#","label":{"label":false}"#, r#","other":{"label":"longer-than-ifname"}"#);
    assert_eq!(decoded(&other), expected);
    invalid(&dump("", r#","label":"ok","lab\u0065l":"ok""#));
}

#[test]
fn address_label_limit_uses_decoded_bytes_including_the_suffix() {
    let expected = decoded(&dump("", ""));
    for name in ["网🚀:1234567", r"\u7f51\ud83d\ude80\u003a1234567"] {
        let value = format!(r#""{name}""#);
        assert_eq!(serde_json::from_str::<String>(&value).unwrap().len(), 15);
        assert_eq!(decoded(&label(&value)), expected);
        invalid(&label(&format!(r#""{name}8""#)));
    }
    invalid(&label(&format!(r#""{}""#, "x".repeat(128 * 1024))));
}

#[test]
fn address_labels_reject_non_strings_and_decoded_controls() {
    for value in [
        "null", "false", "1", "[]", "{}", r#""n\u0000""#, r#""n\u009f""#,
        r#""n\u202e""#, r#""n\ud80d\udc30""#,
    ] {
        invalid(&label(value));
    }
    // A literal escape sequence is ordinary label text.
    assert_eq!(decoded(&label(r#""n\\u009f""#)), decoded(&dump("", "")));
}

#[test]
fn queue_counts_are_optional_independent_and_link_local() {
    let expected = decoded(&dump("", ""));
    for key in QUEUES {
        for n in [0, 1, u32::MAX] {
            assert_eq!(decoded(&dump(&format!(r#","{key}":{n}"#), "")), expected);
        }
    }
    let output = dump(
        r#","num_rx_queues":0,"num_tx_queues":4294967295,"other":{"num_rx_queues":-1}"#,
        r#","num_rx_queues":null,"num_tx_queues":false"#,
    );
    assert_eq!(decoded(&output), expected);
}

#[test]
fn queue_counts_cannot_wrap_round_or_underflow() {
    for key in QUEUES {
        for n in [
            "-1", "-0", "-4294967296", "4294967296", "18446744073709551616",
            "4294967295.00000001", "1e-9999", "1e0",
        ] {
            invalid(&dump(&format!(r#","{key}":{n}"#), ""));
        }
    }
}

#[test]
fn queue_counts_reject_coercion_and_duplicate_escaped_keys() {
    for key in QUEUES {
        let escaped = key.replace('_', r"\u005f");
        for value in [r#""1""#, "true", "null", "[]", "{}"] {
            invalid(&dump(&format!(r#","{escaped}":{value}"#), ""));
        }
        invalid(&dump(&format!(r#","{key}":1,"{escaped}":1"#), ""));
    }
}

#[test]
fn cuts_inside_the_final_label_or_number_are_not_partial_successes() {
    // Leave the outer delimiters intact too, as when a field was cut upstream.
    for text in [r"n\", r"n\u", r"n\u7f5", r"n\ud83d", r"n\ud83d\ude8"] {
        let reply = label(&format!(r#""{text}""#));
        invalid(&reply);
        let end = reply.rfind(text).unwrap() + text.len();
        invalid(&reply[..end]);
    }
    for text in ["-", "1.", "1e", "1e-"] {
        invalid(&dump(&format!(r#","num_rx_queues":{text}"#), ""));
    }
}

#[test]
fn blank_looking_input_and_ansi_diagnostics_do_not_mean_zero_interfaces() {
    for text in ["\u{115f}\u{2800}", "\u{3164}\u{ffa0}", "\x1b[0m", "\u{9b}0m"] {
        invalid(text);
        invalid(&format!("[{text}]"));
        invalid(&format!("[]\n{text}"));
    }
    assert_eq!(decoded("[\n   \n]"), json!([]));
}

#[test]
fn a_nonempty_snapshot_can_close_on_the_last_allowed_byte() {
    const LIMIT: usize = 512 * 1024;
    let reply = dump(r#","num_tx_queues":4294967295"#, r#","label":"网🚀:1234567""#);
    let mut exact = " ".repeat(LIMIT - reply.len()) + &reply;
    assert_eq!(exact.len(), LIMIT);
    assert_eq!(decoded(&exact), decoded(&dump("", "")));
    invalid(&exact[..LIMIT - 1]);
    exact.insert(0, ' ');
    assert_eq!(NetworkInterface::parse_output(&exact, 0).unwrap_err(), "网络接口列表超过 512 KiB 限制");
}

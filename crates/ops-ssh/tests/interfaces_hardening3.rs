//! In-memory iproute2 output. Keep raw JSON for escapes, duplicate keys and exact numbers.
use ops_ssh::NetworkInterface;
use serde_json::{json, Value};

const INVALID: &str = "网络接口数据格式异常或字段超限，请检查远端 iproute2 的 JSON 支持";
const SNAPSHOT: &str = r#"[
    {"ifindex":1,"ifname":"net1","flags":[],"operstate":"DOWN","link_type":"none","addr_info":[]},
    {"ifindex":2,"ifname":"网\ud83d\ude80","flags":["UP"],"operstate":"UP","link_type":"ether",
     "addr_info":[
        {"family":"inet","local":"192.0.2.2","prefixlen":24},
        {"family":"inet6","local":"2001:db8::2","prefixlen":64}
     ]}
]"#;
const LINK: &str = r#""ifindex":2"#;
const ADDRESS: &str = r#""prefixlen":64"#;
const UNSIGNED_FIELDS: [(&str, &str); 3] = [
    (LINK, "txqlen"),
    (ADDRESS, "valid_life_time"),
    (ADDRESS, "preferred_life_time"),
];

#[track_caller]
fn decoded(output: &str) -> Value {
    json!(NetworkInterface::parse_output(output, 0).unwrap())
}

#[track_caller]
fn invalid(output: &str) {
    assert_eq!(NetworkInterface::parse_output(output, 0).unwrap_err(), INVALID);
}

// Insert fields after a known member of the second link or one of its addresses.
fn extra(after: &str, fields: &str) -> String {
    assert!(SNAPSHOT.contains(after));
    SNAPSHOT.replacen(after, &format!("{after},{fields}"), 1)
}

#[test]
fn every_truncation_of_a_nonempty_multiline_dump_fails_atomically() {
    let output = extra(ADDRESS, r#""label":"a\"b\\c","valid_life_time":4294967295"#);
    assert_eq!(decoded(&output)[1]["name"], "网🚀");
    for (end, _) in output.char_indices() {
        let error = NetworkInterface::parse_output(&output[..end], 0).unwrap_err();
        assert_eq!(error, INVALID, "cut at byte {end}");
    }
    for tail in ["\n[", "\n[]", "\nnull", "\nfalse", "\nwarning: demo", "\n\u{feff}"] {
        invalid(&format!("{output}{tail}"));
    }
}

#[test]
fn empty_refresh_cannot_reuse_or_mask_an_adjacent_snapshot() {
    let expected = decoded(SNAPSHOT);
    invalid(&format!("[]\n{SNAPSHOT}"));
    for output in ["[\n,\n]", "[\n\"\"\n]", "[\n \n"] {
        invalid(output);
    }
    for code in [-1, i32::MIN, i32::MAX] {
        let error = NetworkInterface::parse_output("", code).unwrap_err();
        assert_ne!(error, INVALID);
        assert_eq!(NetworkInterface::parse_output(SNAPSHOT, code).unwrap_err(), error);
    }
    assert_eq!(decoded(" [\n ]\n"), json!([]));
    assert_eq!(decoded(SNAPSHOT), expected);
}

#[test]
fn invisible_controls_in_literal_or_escaped_names_cannot_mask_duplicates() {
    for (ch, escape) in [
        ('\u{034f}', r"\u034f"),
        ('\u{1d173}', r"\uD834\uDD73"),
        ('\u{1d17a}', r"\uD834\uDD7A"),
        ('\u{e0001}', r"\udb40\udc01"),
        ('\u{e0020}', r"\udb40\udc20"),
        ('\u{e007f}', r"\udb40\udc7f"),
    ] {
        assert_eq!(serde_json::from_str::<char>(&format!(r#""{escape}""#)).unwrap(), ch);
        for name in [format!("net{ch}1"), format!("net{escape}1")] {
            invalid(&SNAPSHOT.replace(r"网\ud83d\ude80", &name));
        }
    }
}

#[test]
fn controls_are_checked_in_discarded_keys_values_and_counters() {
    for escape in [r"\u034f", r"\ud834\udd75", r"\udb40\udc01", r"\udb40\udc41"] {
        invalid(&extra(ADDRESS, &format!(r#""valid{escape}_life_time":0"#)));
        invalid(&extra(ADDRESS, &format!(r#""other":[{{"text":"x{escape}y"}}]"#)));
        invalid(&extra(LINK, &format!(r#""stats64":{{"tx":{{"by{escape}tes":1}}}}"#)));
    }
}

#[test]
fn visible_combining_marks_and_supplementary_letters_round_trip() {
    let output = SNAPSHOT.replace("net1", "é").replace(r"网\ud83d\ude80", r"e\u0301");
    let rows = decoded(&output);
    assert_eq!(rows[0]["name"], "é");
    assert_eq!(rows[1]["name"], "e\u{301}");
    assert_eq!(decoded(&output.replace(r"e\u0301", "𠀀"))[1]["name"], "𠀀");
}

#[test]
fn optional_queue_length_and_address_lifetimes_keep_the_same_wire_data() {
    let expected = decoded(SNAPSHOT);
    for value in [0, 1, u32::MAX] {
        let link = extra(LINK, &format!(r#""txqlen":{value}"#));
        assert_eq!(decoded(&link), expected);
        let fields = format!(r#""valid_life_time":{value},"preferred_life_time":{value}"#);
        for member in [r#""prefixlen":24"#, ADDRESS] {
            assert_eq!(decoded(&extra(member, &fields)), expected);
        }
    }
    assert_eq!(decoded(&extra(ADDRESS, r#""preferred_life_time":0"#)), expected);
    assert_eq!(decoded(&extra(LINK, r#""valid_life_time":-1,"other":{"txqlen":null}"#)), expected);
    assert_eq!(decoded(&extra(ADDRESS, r#""txqlen":-1,"other":{"preferred_life_time":0.5}"#)), expected);
}

#[test]
fn queue_length_and_lifetimes_reject_negative_and_overflowing_numbers() {
    for (member, key) in UNSIGNED_FIELDS {
        for value in ["-1", "-0", "-4294967296", "4294967296", "18446744073709551616"] {
            invalid(&extra(member, &format!(r#""{key}":{value}"#)));
        }
    }
}

#[test]
fn queue_length_and_lifetimes_reject_null_and_coercions() {
    for (member, key) in UNSIGNED_FIELDS {
        for value in ["null", "true", "1.0", "1e2", "0.5", r#""42""#, "[]", "{}"] {
            invalid(&extra(member, &format!(r#""{key}":{value}"#)));
        }
    }
}

#[test]
fn decoded_duplicate_fields_and_flags_are_local_to_their_object() {
    for (member, fields) in [
        (LINK, r#""txqlen":1,"txq\u006cen":1"#),
        (ADDRESS, r#""valid_life_time":1,"valid_life_tim\u0065":2"#),
        (ADDRESS, r#""preferred_life_time":1,"preferre\u0064_life_time":1"#),
        (ADDRESS, r#""meta":[{"🚀":true,"\ud83d\ude80":false}]"#),
    ] {
        invalid(&extra(member, fields));
    }
    invalid(&SNAPSHOT.replace(r#"["UP"]"#, r#"["UP","LOWER_UP","U\u0050"]"#));
    let distinct = extra(ADDRESS, r#""meta":[{"🚀":true},{"\ud83d\ude80":false}]"#);
    assert_eq!(decoded(&distinct), decoded(SNAPSHOT));
}

#[test]
fn invalid_surrogates_are_rejected_even_in_discarded_address_metadata() {
    for bad in [r"\udc00", r"\ud800\u0041", r"\udb40\udb40", r"\udfff\ud800", r"\u0xyz"] {
        invalid(&extra(ADDRESS, &format!(r#""meta":[{{"{bad}":true}}]"#)));
        invalid(&extra(ADDRESS, &format!(r#""meta":[{{"key":"{bad}"}}]"#)));
    }
}

#[test]
fn escaped_address_metadata_limits_count_decoded_supplementary_bytes() {
    let exact = r"\ud83d\ude80".repeat(64);
    let fields = format!(r#""meta":[{{"{exact}":"{exact}"}}]"#);
    assert_eq!(decoded(&extra(ADDRESS, &fields)), decoded(SNAPSHOT));
    invalid(&extra(ADDRESS, &format!(r#""meta":[{{"{exact}a":0}}]"#)));
    invalid(&extra(ADDRESS, &format!(r#""meta":[{{"label":"{exact}a"}}]"#)));
}

#[test]
fn oversized_known_fields_fail_below_the_snapshot_limit() {
    let padding = "x".repeat(128 * 1024);
    for field in [r"网\ud83d\ude80", "UP", r#""operstate":"UP"#, "ether", "inet6", "2001:db8::2"] {
        let output = SNAPSHOT.replacen(field, &format!("{field}{padding}"), 1);
        assert!(output.len() < 512 * 1024);
        invalid(&output);
    }
    invalid(&extra(LINK, &format!(r#""address":"{padding}""#)));
}

#[test]
fn index_and_prefix_cannot_wrap_or_round_into_the_valid_range() {
    let max = SNAPSHOT.replace(LINK, r#""ifindex":4294967295"#);
    assert_eq!(decoded(&max), decoded(SNAPSHOT));
    for value in ["4294967296", "18446744073709551616", "-2147483649", "2e0", "2.0000000000000001"] {
        invalid(&SNAPSHOT.replace(LINK, &format!(r#""ifindex":{value}"#)));
    }
    for value in ["256", "320", "-256", "-0", "1e-9999", "64.0000000000000001"] {
        invalid(&SNAPSHOT.replace(ADDRESS, &format!(r#""prefixlen":{value}"#)));
    }
}

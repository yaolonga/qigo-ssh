//! Synthetic snapshots for the second round of iproute2 parser checks.
use ops_ssh::NetworkInterface;
use serde_json::{json, Value};

const INVALID: &str = "网络接口数据格式异常或字段超限，请检查远端 iproute2 的 JSON 支持";

fn link(index: u32) -> Value {
    json!({
        "ifindex": index, "ifname": format!("demo{index}"), "link_type": "ether",
        "flags": ["BROADCAST"], "operstate": "DOWN",
        "addr_info": [
            {"family":"inet", "local":"192.0.2.10", "prefixlen":24},
            {"family":"inet6", "local":"fe80::a", "prefixlen":64}
        ]
    })
}

#[track_caller]
fn decoded(row: &Value) -> Value {
    let rows = NetworkInterface::parse_output(&json!([row]).to_string(), 0).unwrap();
    assert_eq!(rows.len(), 1);
    json!(rows)[0].take()
}

#[track_caller]
fn invalid(output: &str) {
    assert_eq!(NetworkInterface::parse_output(output, 0).unwrap_err(), INVALID);
}

#[track_caller]
fn invalid_second(row: &Value) {
    invalid(&json!([link(1), row]).to_string());
}

// Insert raw JSON so a Value cannot round an overflow or collapse duplicate keys.
#[track_caller]
fn invalid_fields(fields: &str) {
    let mut second = link(2);
    second["placeholder"] = Value::Null;
    let batch = json!([link(1), second]).to_string().replace(r#""placeholder":null"#, fields);
    assert!(serde_json::from_str::<Value>(&batch).is_ok(), "malformed fixture");
    invalid(&batch);
}

#[test]
fn ipv6_preserves_expanded_compressed_and_embedded_ipv4_spellings() {
    let mut row = link(1);
    let addresses = [
        ("::", 0), ("0000:0000:0000:0000:0000:0000:0000:0001", 128),
        ("2001:0Db8:0:1:2:3:4:5", 127), ("fd12:3456:789A::", 48),
        ("fe80::aBc", 10), ("ff02::1:ff00:1", 16), ("::192.0.2.9", 96),
        ("::FFFF:c000:0209", 128), ("64:ff9b::192.0.2.9", 96),
    ];
    row["addr_info"] = addresses.iter().map(|(ip, prefix)| {
        json!({"family":"inet6", "local":ip, "prefixlen":prefix})
    }).collect();
    let expected: Vec<_> = addresses.iter().map(|(ip, prefix)| format!("{ip}/{prefix}")).collect();
    let result = decoded(&row);
    assert_eq!(result["ipv6"], json!(expected));
    assert_eq!(result["ipv4"], json!([]));
}

#[test]
fn malformed_ipv6_groups_wrappers_and_dotted_tails_fail_the_batch() {
    let mut row = link(2);
    for local in [
        "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "1:2:3:4:5:6:7::8",
        "2001::db8::1", "2001:00000::1", "[2001:db8::1]", "[::1]:22",
        "fe80::a/64", " ::1", "::1 ", "::ffff:192.0.2.256", "::ffff:192.0.2.01",
        "::ffff:192.0.2", "192.0.2.9::1", "1:2:3:4:5:6:7:192.0.2.9",
    ] {
        row["addr_info"][1]["local"] = json!(local);
        invalid_second(&row);
    }
}

#[test]
fn quoted_names_and_supplementary_characters_use_decoded_bytes() {
    let mut row = link(2);
    for name in [r#"=a"b\c"#, "@vlan%7#1", "-br[2]", "网卡🚀.1234"] {
        row["ifname"] = json!(name);
        assert_eq!(decoded(&row)["name"], name);
    }
    let batch = json!([link(1), row]).to_string();
    let escaped = batch.replace("🚀", r"\ud83d\ude80");
    let rows = NetworkInterface::parse_output(&escaped, 0).unwrap();
    assert_eq!(json!(rows)[1]["name"], "网卡🚀.1234");
    invalid(&escaped.replace(".1234", ".12345"));
    for escape in [r"\u002f", r"\u003a", r"\u3000", r"\ud83d"] {
        invalid(&batch.replace("🚀", escape));
    }
}

#[test]
fn invisible_formatting_cannot_distinguish_two_interface_names() {
    let batch = json!([link(1), link(2)]).to_string();
    for c in [
        '\u{00ad}', '\u{180e}', '\u{2061}', '\u{2062}', '\u{2063}', '\u{2064}',
        '\u{206a}', '\u{206f}', '\u{fff9}', '\u{fffa}', '\u{fffb}',
    ] {
        invalid(&batch.replace("demo2", &format!("demo{c}1")));
        invalid(&batch.replace("demo2", &format!(r"demo\u{:04x}1", c as u32)));
    }
}

#[test]
fn invisible_formatting_cannot_disguise_mtu_or_counter_keys() {
    for fields in [
        r#""m\u00adtu":0"#, r#""st\u180eats64":{"tx":false}"#,
        r#""stats":{"r\u2061x":{}}"#, r#""stats64":{"rx":{"by\u206ates":0}}"#,
        r#""stats":{"extra":[{"label":"de\ufff9mo"}]}"#,
    ] {
        invalid_fields(fields);
    }
}

#[test]
fn optional_mtu_accepts_nonzero_unsigned_values_without_a_16_bit_cutoff() {
    let mut row = link(1);
    let expected = decoded(&row);
    for mtu in [1, 1280, 9000, 65535, 65536, u32::MAX] {
        row["mtu"] = json!(mtu);
        assert_eq!(decoded(&row), expected);
    }
}

#[test]
fn mtu_rejects_zero_overflow_and_non_integer_json() {
    for value in ["0", "-1", "4294967296", "1.5", "1500.0", "15e2", r#""1500""#,
                  "false", "null", "[]", "{}"] {
        invalid_fields(&format!(r#""mtu":{value}"#));
    }
    invalid_fields(r#""m\u0074u":-1"#);
    invalid_fields(r#""mtu":1500,"m\u0074u":9000"#);
}

#[test]
fn counter_wrap_or_reset_between_snapshots_needs_no_arithmetic() {
    let mut row = link(1);
    let expected = decoded(&row);
    for (key, max) in [("stats", u64::from(u32::MAX)), ("stats64", u64::MAX)] {
        for count in [max - 1, max, 0, 3] {
            row[key] = json!({
                "rx":{"bytes":count, "packets":max, "dropped":0},
                "tx":{"bytes":max, "packets":count, "errors":0}
            });
            assert_eq!(decoded(&row), expected);
        }
        row.as_object_mut().unwrap().remove(key);
    }
}

#[test]
fn counter_overflow_cannot_pass_as_a_rounded_float() {
    let mut row = link(1);
    row["stats64"] = json!({"rx":{"bytes":4294967296_u64}, "tx":{"packets":9007199254740993_u64}});
    assert_eq!(decoded(&row), decoded(&link(1)));
    for (key, overflow) in [("stats", "4294967296"), ("stats64", "18446744073709551616")] {
        for field in ["rx", "tx"] {
            invalid_fields(&format!(r#""{key}":{{"{field}":{{"bytes":{overflow}}}}}"#));
        }
    }
}

#[test]
fn counters_reject_negative_fractional_or_coerced_values() {
    for value in ["-1", "-0", "0.5", "1e3", r#""42""#, "true", "null", "[]", "{}"] {
        invalid_fields(&format!(r#""stats64":{{"rx":{{"bytes":1}},"tx":{{"packets":{value}}}}}"#));
        invalid_fields(&format!(r#""stats":{{"rx":{{"errors":{value}}}}}"#));
    }
}

#[test]
fn statistics_require_objects_and_preserve_metadata_checks() {
    for fields in [
        r#""stats":null"#, r#""stats64":[]"#, r#""stats":{"rx":1}"#,
        r#""stats64":{"tx":null}"#, r#""stats64":{"rx":[]}"#,
        r#""stats64":{"rx":{"bytes":2,"b\u0079tes":3}}"#,
        r#""stats":{"tx":{},"t\u0078":{}}"#, r#""stats64":{},"stats\u00364":{}"#,
        r#""stats":{"rx":{"ba\u0000d":1}}"#, r#""stats64":{"extra":{"label":"x\u202ey"}}"#,
    ] {
        invalid_fields(fields);
    }
    let mut row = link(2);
    let key = "网".repeat(85) + "a";
    row["stats64"] = json!({"tx":{(key.clone()):1}});
    assert_eq!(decoded(&row), decoded(&link(2)));
    row["stats64"] = json!({"tx":{(key + "b"):1}});
    invalid_second(&row);
}

#[test]
fn traffic_checks_are_local_to_link_statistics() {
    let mut row = link(1);
    let expected = decoded(&row);
    row["stats"] = json!({"rx":{"bytes":0}, "extra":[true, -1, 0.25, null]});
    row["stats64"] = json!({"tx":{"packets":1}});
    row["extra"] = json!({"mtu":0, "stats":{"rx":false}});
    row["addr_info"][1]["stats64"] = json!({"tx":"label"});
    assert_eq!(decoded(&row), expected);
}

#[test]
fn down_and_unknown_keep_both_address_families_across_admin_changes() {
    let mut row = link(1);
    for state in ["DOWN", "UNKNOWN"] {
        row["operstate"] = json!(state);
        for (flags, up) in [(json!(["RUNNING", "LOWER_UP"]), false), (json!(["NO-CARRIER","UP"]), true)] {
            row["flags"] = flags;
            assert_eq!(decoded(&row), json!({
                "name":"demo1", "mac":null, "up":up, "operState":state,
                "ipv4":["192.0.2.10/24"], "ipv6":["fe80::a/64"]
            }));
        }
    }
    for state in [Value::Null, json!(0), json!(""), json!("unknown"), json!("DOWN ")] {
        row["operstate"] = state;
        invalid_second(&row);
    }
}

#[test]
fn blank_or_invisible_output_never_means_a_successful_empty_refresh() {
    let blank = " ".repeat(512 * 1024);
    for output in [&blank[..], "\u{feff}", "\u{feff}[]", "\u{200b}", r#""""#, "[]\n\u{a0}"] {
        invalid(output);
    }
    for code in [1, 124, 127, 255] {
        let reason = NetworkInterface::parse_output("[]", code).unwrap_err();
        assert_eq!(NetworkInterface::parse_output("", code).unwrap_err(), reason);
        assert_ne!(reason, INVALID);
    }
    assert!(NetworkInterface::parse_output("\n [ \n\n ] \n", 0).unwrap().is_empty());
}

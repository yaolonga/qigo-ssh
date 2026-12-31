//! Synthetic responses to the fixed Docker query. No SSH or Docker process.
use ops_ssh::Container;
use serde_json::{json, Value};

const END: &str = "HARBOR_DOCKER_END\n";

fn row(id: usize) -> Value {
    json!({
        "id": format!("{id:012x}"),
        "name": "sample-worker",
        "image": "fixture.invalid/app:3",
        "state": "running",
        "status": "Up 3 hours",
        "createdAt": "2024-02-29 23:59:59 -0330 NST",
        "ports": "53/udp"
    })
}

#[track_caller]
fn decoded(line: &str) -> Value {
    let rows = Container::parse_output(&format!("{line}\n{END}"), 0).unwrap();
    assert_eq!(rows.len(), 1);
    serde_json::to_value(&rows[0]).unwrap()
}

#[track_caller]
fn rejected(output: &str, code: i32) -> String {
    let error = Container::parse_output(output, code).unwrap_err();
    assert!(!error.contains("fixture.invalid") && !error.contains("sample-worker"));
    error
}

#[track_caller]
fn reject_middle(line: &str) {
    rejected(&format!("{}\n{line}\n{}\n{END}", row(1), row(3)), 0);
}

#[test]
fn invisible_joiner_musical_controls_and_tags_fail_raw_and_escaped() {
    for (control, escape) in [
        ('\u{034f}', r"\u034F"),
        ('\u{1d173}', r"\uD834\uDD73"),
        ('\u{1d17a}', r"\uD834\uDD7A"),
        ('\u{e0001}', r"\uDB40\uDC01"),
        ('\u{e0020}', r"\uDB40\uDC20"),
        ('\u{e0061}', r"\uDB40\uDC61"),
        ('\u{e007f}', r"\uDB40\uDC7F"),
    ] {
        for key in ["image", "status", "createdAt"] {
            let mut value = row(2);
            value[key] = json!(format!("{}MARKtail", value[key].as_str().unwrap()));
            let line = value.to_string();
            reject_middle(&line.replace("MARK", &control.to_string()));
            reject_middle(&line.replace("MARK", escape));
        }
    }
}

#[test]
fn failed_command_does_not_take_diagnostics_from_complete_or_truncated_rows() {
    let mut value = row(2);
    value["name"] = json!("timeout-worker");
    value["status"] = json!("permission denied");
    let line = value.to_string();
    for (code, diagnostic) in [
        (1, ""),
        (1, "Cannot connect to the Docker daemon\n"),
        (124, ""),
        (255, ""),
    ] {
        let expected = rejected(diagnostic, code);
        for data in [&line[..], &line[..line.len() - 1]] {
            assert_eq!(rejected(&format!("{data}\n{diagnostic}"), code), expected);
        }
    }
    assert!(rejected(&format!("{line}\n{END}"), 255).contains("断开"));
}

#[test]
fn marker_text_and_diagnostic_words_inside_a_string_are_ordinary_data() {
    let mut value = row(2);
    value["status"] = json!("运行中 ⚙️ e\u{301} 𝄞 HARBOR_DOCKER_END timeout");
    let line = value.to_string().replace('𝄞', r"\ud834\udd1e");
    assert_eq!(decoded(&line)["status"], value["status"]);

    // Keep the actual trailer intact while breaking the JSON string at the marker.
    let (head, tail) = line.split_once("HARBOR_DOCKER_END").unwrap();
    rejected(&format!("{head}{END}"), 0);
    rejected(&format!("{head}{END}{tail}\n{END}"), 0);
    rejected(&format!("{line}\nHARBOR_DOCKER_EN\n{END}"), 0);
}

#[test]
fn empty_response_cannot_hide_prefixes_suffixes_or_a_failed_exit() {
    for extra in ["\0", "\u{feff}", "\u{e0020}", "\u{2028}", "\u{3000}", "\x1b[0m"] {
        rejected(&format!("{extra}{END}"), 0);
        rejected(&format!("{END}{extra}"), 0);
        rejected(&format!("{extra}\n{END}"), 0);
    }
    for code in [i32::MIN, -1, 256, i32::MAX] {
        rejected("", code);
        rejected(END, code);
        rejected(&format!("{}\n{END}", row(2)), code);
    }
    assert!(Container::parse_output(END, 0).unwrap().is_empty());
}

// Escape every UTF-16 code unit, including both halves of supplementary characters.
fn escaped(text: &str) -> String {
    text.encode_utf16().map(|unit| format!("\\u{unit:04x}")).collect()
}

#[test]
fn fully_escaped_fields_obey_decoded_limits_and_the_combined_wire_limit() {
    let mut full = row(2);
    let limits = [
        ("name", 255, "w".repeat(255)),
        ("image", 512, "📦".repeat(128)),
        ("status", 256, "🚢".repeat(64)),
        ("createdAt", 64, format!("2024-02-29 23:59:59 -0330 AB{}", "🌐".repeat(9))),
        ("ports", 2048, format!("1234/tcp, {}53/udp", "53/udp, ".repeat(254))),
    ];
    for (key, limit, text) in &limits {
        assert_eq!(text.len(), *limit);
        let mut value = row(2);
        value[*key] = json!("MARK");
        let encoded = escaped(text);
        let line = value.to_string().replace("MARK", &encoded);
        assert_eq!(decoded(&line)[*key], *text);
        // Add a single decoded byte. A fifth port digit still gives a legal port.
        let over = if *key == "ports" {
            format!(r"\u0031{encoded}")
        } else {
            format!(r"{encoded}\u0078")
        };
        reject_middle(&value.to_string().replace("MARK", &over));
        full[*key] = json!(text);
    }

    let mut wire = full.to_string();
    assert_eq!(decoded(&wire)["status"], full["status"]);
    for (_, _, text) in &limits {
        wire = wire.replace(text, &escaped(text));
    }
    assert!(wire.len() > 16 * 1024);
    assert!(rejected(&format!("{wire}\n{END}"), 0).contains("16 KiB"));
}

#[test]
fn identical_values_cannot_mask_duplicate_escaped_keys_in_either_order() {
    let value = row(2);
    let line = value.to_string();
    for (key, field) in value.as_object().unwrap() {
        let duplicate = format!(r#""{}":{field}"#, escaped(key));
        reject_middle(&format!("{{{duplicate},{}", &line[1..]));
        reject_middle(&format!("{},{duplicate}}}", &line[..line.len() - 1]));
    }
}

#[test]
fn last_permitted_row_still_checks_the_first_decoded_id() {
    let mut output = String::new();
    for id in 1..2048 {
        output.push_str(&format!("{}\n", row(id)));
    }
    let mut last = row(1);
    last["name"] = json!("renamed");
    let line = last.to_string()
        .replace(r#""id""#, r#""\u0069\u0064""#)
        .replace("000000000001", &escaped("000000000001"));
    output.push_str(&format!("{line}\n{END}"));
    assert!(output.len() < 512 * 1024);
    let error = rejected(&output, 0);
    assert!(error.contains("重复 ID") && !error.contains("000000000001"));
}

#[test]
fn negative_and_overflowing_endpoints_never_wrap_to_valid_ports() {
    let mut value = row(2);
    for number in ["-0", "-1", "−1", "65537", "18446744073709551617", &"9".repeat(1800)] {
        for entry in [
            format!("{number}/tcp"),
            format!("[::1]:{number}->1/udp"),
            format!("1->{number}/sctp"),
            format!("{number}-2->1-2"),
            format!("1-2->1-{number}"),
        ] {
            let ports = format!("53/udp, {entry}, 80/tcp");
            assert!(ports.len() <= 2048);
            value["ports"] = json!(ports);
            reject_middle(&value.to_string().replace('-', r"\u002d"));
        }
    }
}

#[test]
fn timestamp_rejects_truncated_offsets_negative_components_and_calendar_overflow() {
    let mut value = row(2);
    let stamp = "2000-02-29 23:59:59 -0330";
    value["createdAt"] = json!(stamp);
    assert_eq!(decoded(&value.to_string())["createdAt"], stamp);
    for end in 20..stamp.len() {
        value["createdAt"] = json!(&stamp[..end]);
        reject_middle(&value.to_string());
    }
    for bad in [
        "1900-02-29 23:59:59 -0330",
        "2024-02-00 00:00:00 +0000",
        "2024-02-29 -1:00:00 +0000",
        "2024-02-29 23:59:60 +0000",
        "2024-02-29 23:59:59 -2400",
        "2024-02-29 23:59:59 +99999",
        "2024-02-29 23:59:59 +000🕒",
    ] {
        value["createdAt"] = json!(bad);
        reject_middle(&value.to_string());
    }
}

#[test]
fn non_string_fields_cannot_stand_in_for_missing_or_empty_text() {
    let value = row(2);
    for key in value.as_object().unwrap().keys() {
        for invalid in [Value::Null, json!(false), json!([]), json!({}), json!([value[key]])] {
            let mut bad = value.clone();
            bad[key] = invalid;
            reject_middle(&bad.to_string());
        }
    }
}

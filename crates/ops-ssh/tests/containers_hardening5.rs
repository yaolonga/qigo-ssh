//! Synthetic responses to the fixed remote Docker query. No SSH or Docker.
use ops_ssh::Container;
use serde_json::{json, Value};

const END: &str = "HARBOR_DOCKER_END\n";
const STAMP: &str = "2024-01-31 23:59:59 +2359";
const FILLERS: [char; 5] = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{2800}'];

fn row(id: u32) -> Value {
    json!({
        "id": format!("{id:012x}"),
        "name": "fixture-worker",
        "image": "fixture.invalid/app:5",
        "state": "running",
        "status": "Up 5 hours",
        "createdAt": STAMP,
        "ports": ""
    })
}

#[track_caller]
fn decoded(line: &str) -> Value {
    let rows = Container::parse_output(&format!("{line}\n{END}"), 0).unwrap();
    assert_eq!(rows.len(), 1);
    json!(rows[0])
}

#[track_caller]
fn reject_middle(line: &str) -> String {
    let batch = format!("{}\n{line}\n{}\n{END}", row(1), row(3));
    let error = Container::parse_output(&batch, 0).unwrap_err();
    assert!(!error.contains("fixture-worker") && !error.contains("fixture.invalid"));
    error
}

#[test]
fn fillers_alone_or_with_selectors_cannot_supply_text_or_a_zone() {
    for filler in FILLERS {
        for (key, text) in [
            ("image", "MARK".to_owned()),
            ("status", " \u{3000}MARK\u{fe0f}".to_owned()),
            ("createdAt", format!("{STAMP} \u{e0100}MARK\u{a0}")),
        ] {
            let mut value = row(2);
            value[key] = json!(text);
            let line = value.to_string();
            reject_middle(&line.replace("MARK", &filler.to_string()));
            reject_middle(&line.replace("MARK", &format!("\\u{:04x}", filler as u32)));
        }
    }
}

#[test]
fn fillers_with_one_visible_byte_survive_at_the_decoded_limits() {
    for (key, mut text, limit) in [
        ("image", "\u{e0100}".to_owned(), 512),
        ("status", String::new(), 256),
        ("createdAt", format!("{STAMP} \u{e0100}"), 64),
    ] {
        let mut value = row(2);
        // Each filler takes three bytes. Leave one byte for visible text.
        text.extend(FILLERS.into_iter().cycle().take((limit - text.len() - 1) / 3));
        value[key] = json!(text);
        reject_middle(&value.to_string());
        text.push('X');
        assert_eq!(text.len(), limit);
        value[key] = json!(text);
        let wire = value.to_string().replace('\u{2800}', r"\u2800");
        assert_eq!(decoded(&wire)[key], text);
        reject_middle(&wire.replace('X', "XX"));
    }
}

#[test]
fn control_escapes_are_decoded_once_in_display_fields() {
    let stamp = format!("{STAMP} MARKend");
    for code in (0..=0x1f).chain(0x7f..=0x9f) {
        let control = char::from_u32(code).unwrap();
        let escape = format!("\\u{code:04x}");
        for (key, text) in [
            ("image", "fixture.invalid/MARKend"),
            ("status", "Up MARKend"),
            ("createdAt", stamp.as_str()),
        ] {
            let mut value = row(2);
            value[key] = json!(text);
            let line = value.to_string();
            reject_middle(&line.replace("MARK", &control.to_string()));
            reject_middle(&line.replace("MARK", &escape));
            // A literal backslash followed by uXXXX is ordinary display text.
            let literal = line.replace("MARK", &format!("\\{escape}"));
            assert_eq!(decoded(&literal)[key], text.replace("MARK", &escape));
        }
    }
}

#[test]
fn truncated_key_escapes_fail_with_intact_values_and_following_rows() {
    let value = row(2);
    let line = value.to_string();
    for key in value.as_object().unwrap().keys() {
        let (prefix, last) = key.split_at(key.len() - 1);
        let escape = format!("\\u{:04x}", last.as_bytes()[0]);
        let with_escape = |suffix: &str| {
            line.replace(&format!(r#""{key}":"#), &format!(r#""{prefix}{suffix}":"#))
        };
        assert_eq!(decoded(&with_escape(&escape))[key], value[key]);
        for cut in 1..escape.len() {
            reject_middle(&with_escape(&escape[..cut]));
        }
    }
}

#[test]
fn two_escaped_spellings_of_the_same_key_fail_even_on_a_full_line() {
    const MAX_LINE: usize = 16 * 1024;
    let line = row(2).to_string().replace(r#""ports""#, r#""\u0070orts""#);
    assert_eq!(decoded(&line)["ports"], "");
    let duplicate = line.replacen('{', r#"{"port\u0073":"53/udp","#, 1);
    let full = format!("{duplicate:MAX_LINE$}");
    assert_eq!(full.len(), MAX_LINE);
    assert!(reject_middle(&full).contains("格式异常"));
    assert!(reject_middle(&format!("{full} ")).contains("16 KiB"));
}

#[test]
fn empty_and_all_space_responses_obey_the_byte_cap_before_exit_status() {
    let spaces = " ".repeat(512 * 1024);
    let over = format!("{spaces} ");
    for code in [0, 124, 127, -1] {
        let expected = Container::parse_output("", code).unwrap_err();
        assert_eq!(Container::parse_output(&spaces, code).unwrap_err(), expected);
        assert!(Container::parse_output(&over, code).unwrap_err().contains("512 KiB"));
    }
    assert!(Container::parse_output(END, 0).unwrap().is_empty());
}

#[test]
fn shifted_equal_width_ranges_still_require_each_endpoint_in_bounds() {
    let mut value = row(2);
    for (left, right, valid) in [
        ("00001-65534", "00002-65535", true),
        ("00000-65533", "00002-65535", false),
        ("00001-65534", "00003-65536", false),
        ("-1-65532", "00002-65535", false),
        ("00001-00002", "18446744073709551617-18446744073709551618", false),
    ] {
        for (src, dst) in [(left, right), (right, left)] {
            let ports = format!("53/udp, [::]:{src}->{dst}/tcp");
            value["ports"] = json!(ports);
            let line = value.to_string().replace('-', r"\u002d").replace('>', r"\u003e");
            if valid {
                assert_eq!(decoded(&line)["ports"], ports);
            } else {
                reject_middle(&line);
            }
        }
    }
}

#[test]
fn each_component_of_a_maximal_timestamp_has_its_own_limit() {
    let mut value = row(2);
    let stamp = "9999-12-31 23:59:59 -2359";
    value["createdAt"] = json!(stamp);
    assert_eq!(decoded(&value.to_string())["createdAt"], stamp);
    for (range, over, negative) in [
        (0..4, "10000", "-001"),
        (5..7, "13", "-1"),
        (8..10, "32", "-1"),
        (11..13, "24", "-1"),
        (14..16, "60", "-1"),
        (17..19, "60", "-1"),
        (21..23, "24", "-1"),
        (23..25, "60", "-1"),
    ] {
        for invalid in [over, negative] {
            let mut bad = stamp.to_owned();
            bad.replace_range(range.clone(), invalid);
            value["createdAt"] = json!(bad);
            reject_middle(&value.to_string());
        }
    }
}

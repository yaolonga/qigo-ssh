//! Only synthetic JSON lines and exit codes. No Docker process or SSH session.
use ops_ssh::Container;
use serde_json::{json, Value};

const END: &str = "HARBOR_DOCKER_END\n";
const STAMP: &str = "2024-02-29 01:02:03 -0330";

fn row(id: usize) -> Value {
    json!({
        "id": format!("{id:012x}"),
        "name": "fixture-worker",
        "image": "fixture.invalid/app:6",
        "state": "running",
        "status": "Up 6 hours",
        "createdAt": format!("{STAMP} UTC"),
        "ports": ""
    })
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|unit| format!("\\u{unit:04X}")).collect()
}

#[track_caller]
fn reject(output: &str) -> String {
    let error = Container::parse_output(output, 0).err().expect("accepted a broken snapshot");
    assert!(!error.contains("fixture-worker") && !error.contains("fixture.invalid"));
    error
}

#[track_caller]
fn decoded(line: &str) -> Value {
    let rows = Container::parse_output(&format!("{line}\n{END}"), 0).unwrap();
    assert_eq!(rows.len(), 1);
    json!(rows[0])
}

fn check_controls(controls: impl Iterator<Item = char> + Clone) {
    for key in ["image", "status", "createdAt"] {
        let mut middle = row(2);
        middle[key] = json!(format!("{}MARK文", middle[key].as_str().unwrap()));
        let batch = format!("{}\n{middle}\n{}\n{END}", row(1), row(3));
        for c in controls.clone() {
            // The wire check precedes JSON decoding. Escaped controls must
            // also fail the separate validation of the decoded field.
            let raw = reject(&batch.replace("MARK", &c.to_string()));
            assert!(raw.contains("格式异常"), "{key} {c:?}");
            let encoded = reject(&batch.replace("MARK", &escaped(c)));
            assert!(encoded.contains("容器字段"), "{key} {c:?}");
        }
    }
}

#[test]
fn reserved_default_ignorables_fail_in_raw_and_escaped_display_text() {
    let reserved = ['\u{2065}', '\u{e0000}'].into_iter()
        .chain('\u{fff0}'..='\u{fff8}')
        .chain('\u{e0002}'..='\u{e001f}')
        .chain('\u{e0080}'..='\u{e00ff}')
        .chain('\u{e01f0}'..='\u{e0fff}');
    assert_eq!(reserved.clone().count(), 3769);
    check_controls(reserved);
}

#[test]
fn shorthand_format_controls_fail_in_raw_and_escaped_display_text() {
    check_controls('\u{1bca0}'..='\u{1bca3}');
}

#[test]
fn a_missing_hex_digit_can_leave_valid_json_but_change_a_selector_to_a_control() {
    let mut value = row(2);
    value["status"] = json!("Up MARK");
    let line = value.to_string();
    let intact = r"\uDB40\uDDEF0";
    assert_eq!(decoded(&line.replace("MARK", intact))["status"], "Up \u{e01ef}0");
    // Losing the E consumes the following 0 as the last digit of U+E01F0.
    let damaged = intact.replace('E', "");
    assert_eq!(damaged, escaped('\u{e01f0}'));
    let bad = line.replace("MARK", &damaged);
    assert!(reject(&format!("{}\n{bad}\n{}\n{END}", row(1), row(3))).contains("容器字段"));
}

#[test]
fn neighboring_text_and_literal_escapes_survive_at_the_decoded_byte_limits() {
    // Swap a three-byte character for a four-byte selector without changing
    // the character count. Literal backslashes must never be decoded twice.
    let suffix = "\u{1bc9f}\u{e0100}\u{e01ef}\\u2065文";
    for (key, prefix, limit) in [
        ("image", "仓库/", 512),
        ("status", "Up ", 256),
        ("createdAt", &format!("{STAMP} ")[..], 64),
    ] {
        let text = format!("{prefix}{}{suffix}", "x".repeat(limit - prefix.len() - suffix.len()));
        assert_eq!(text.len(), limit);
        let mut value = row(2);
        value[key] = json!(text);
        let line = value.to_string().replace('\u{e0100}', &escaped('\u{e0100}'));
        assert_eq!(decoded(&line)[key], text);
        let over = line.replace('文', &escaped('\u{e01ef}'));
        assert!(reject(&format!("{over}\n{END}")).contains("容器字段"));
    }
}

#[test]
fn empty_snapshot_cannot_mask_a_truncated_following_response() {
    let following = format!("{}\n{END}", row(2));
    assert!(Container::parse_output(END, 0).unwrap().is_empty());
    for next in [END, following.as_str()] {
        for cut in 1..next.len() {
            reject(&format!("{END}{}", &next[..cut]));
        }
    }
}

#[test]
fn row_limit_and_invalid_text_take_precedence_over_a_duplicate_id() {
    let mut batch = String::new();
    for id in 1..2048 {
        batch.push_str(&format!("{}\n", row(id)));
    }
    let mut last = row(1);
    last["status"] = json!("Up \u{e01ef}");
    let duplicate = last.to_string().replace('\u{e01ef}', &escaped('\u{e01ef}'));
    let duplicate = format!("{duplicate:16384}");
    let invalid = duplicate.replace(&escaped('\u{e01ef}'), &escaped('\u{e01f0}'));
    assert!(reject(&format!("{batch}{invalid}\n{END}")).contains("容器字段"));
    assert!(reject(&format!("{batch}{invalid} \n{END}")).contains("16 KiB"));
    assert!(reject(&format!("{batch}{duplicate}\n{END}")).contains("重复 ID"));

    batch.push_str(&format!("{}\n", row(2048)));
    assert_eq!(Container::parse_output(&format!("{batch}{END}"), 0).unwrap().len(), 2048);
    assert!(reject(&format!("{batch}{duplicate}\n{END}")).contains("2048"));
}

#[test]
fn final_binding_at_the_port_limit_cannot_hide_signed_or_overflowing_numbers() {
    let mut value = row(2);
    for port in ["65535", "65536", "-65535", "-18446744073709551615", "1e309"] {
        for entry in [format!(":::{port}->1/tcp"), format!(":::1->{port}/tcp")] {
            let mut ports = "53/udp, ".repeat(250);
            ports.extend(std::iter::repeat_n(' ', 2048 - ports.len() - entry.len()));
            ports.push_str(&entry);
            assert_eq!(ports.len(), 2048);
            value["ports"] = json!(ports);
            let line = value.to_string().replace('-', r"\u002D").replace('>', r"\u003E");
            if port == "65535" {
                assert_eq!(decoded(&line)["ports"], ports);
                let over = line.replace(":::", " :::");
                assert!(reject(&format!("{over}\n{END}")).contains("容器字段"));
            } else {
                assert!(reject(&format!("{line}\n{END}")).contains("容器字段"));
            }
        }
    }
}

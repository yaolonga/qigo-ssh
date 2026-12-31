//! Invented responses to the fixed Docker JSONL query. No SSH or Docker process.
use ops_ssh::Container;
use serde_json::{json, Value};

const END: &str = "HARBOR_DOCKER_END\n";
const MAX_LINE: usize = 16 * 1024;

fn row(id: u32) -> Value {
    json!({
        "id": format!("{id:012x}"),
        "name": "worker_2.demo-1",
        "image": "registry.invalid:5000/演示:2",
        "state": "running",
        "status": "Up 2 hours (unhealthy)",
        "createdAt": "2024-02-29 23:59:59 -0330 NST",
        "ports": "127.0.0.1:8080->80/tcp, 53/udp"
    })
}

fn decoded(output: &str) -> Value {
    serde_json::to_value(Container::parse_output(output, 0).unwrap()).unwrap()
}

// An invalid second row must never produce a partial snapshot or echo its data.
#[track_caller]
fn rejected(line: &str) {
    let output = format!("{}\n{line}\n{END}", row(1));
    let error = Container::parse_output(&output, 0).unwrap_err();
    assert!(!error.contains("registry.invalid"));
    assert!(!error.contains("fixture-only"));
}

#[test]
fn empty_snapshot_requires_exact_marker_and_success() {
    assert_eq!(decoded(END), json!([]));
    for output in ["", " ", "\n", END.trim_end(), "HARBOR_DOCKER_END\r\n",
                   &format!("\n{END}"), &format!("{END}{END}"), &format!("{END} ")] {
        assert!(Container::parse_output(output, 0).is_err(), "{output:?}");
    }
    for code in [1, 124, 126, 127, 255] {
        assert!(Container::parse_output(END, code).is_err());
        let output = format!("{}\n{END}", row(1));
        let error = Container::parse_output(&output, code).unwrap_err();
        assert!(!error.contains("registry.invalid"));
    }
}

#[test]
fn truncated_row_or_trailer_cannot_complete_a_snapshot() {
    let line = row(2).to_string().replace('>', r"\u003e");
    for (end, _) in line.char_indices() {
        rejected(&line[..end]);
    }
    let complete = format!("{line}\n{END}");
    for end in line.len()..complete.len() {
        assert!(Container::parse_output(&complete[..end], 0).is_err());
    }
    assert!(Container::parse_output(&format!("{line}{END}"), 0).is_err());
    rejected(&format!("{line}\r"));
    rejected(&format!("{line}{line}"));
    rejected("warning: fixture-only");
    assert_eq!(decoded(&complete)[0]["ports"], row(2)["ports"]);
}

#[test]
fn names_follow_docker_syntax_and_images_preserve_non_whitespace_unicode() {
    let mut value = row(2);
    value["status"] = json!("正在运行 2 小时 ⚙️");
    let escaped = value.to_string().replace("演示", r"\u6f14\u793a");
    value["group"] = json!("running");
    assert_eq!(decoded(&format!("{escaped}\n{END}")), json!([value]));

    for (field, invalid) in [
        ("name", "web api"), ("name", "web-中文"), ("name", "équipe"),
        ("name", "_worker"), ("name", " a"), ("name", "a "),
        ("image", "demo invalid:2"), ("image", "演示\u{3000}镜像"),
        ("image", "demo\u{a0}tag"), ("image", " demo"), ("image", "demo "),
    ] {
        let mut value = row(2);
        value[field] = json!(invalid);
        rejected(&value.to_string());
    }
}

#[test]
fn only_exact_machine_states_determine_the_group() {
    for (state, group) in [
        ("running", "running"), ("exited", "stopped"), ("created", "other"),
        ("paused", "other"), ("restarting", "other"), ("removing", "other"), ("dead", "other"),
    ] {
        let mut value = row(2);
        value["state"] = json!(state);
        let parsed = decoded(&format!("{value}\n{END}"));
        assert_eq!(parsed[0]["group"], group);
        assert_eq!(parsed[0]["state"], state);
        assert_eq!(parsed[0]["status"], value["status"]);
        value["state"] = json!(state.to_ascii_uppercase());
        rejected(&value.to_string());
    }
    for state in ["", "Running", "running ", " exited", "stopped", "unknown", "运行中"] {
        let mut value = row(2);
        value["state"] = json!(state);
        rejected(&value.to_string());
    }
}

#[test]
fn exposed_and_published_ports_keep_the_original_display_text() {
    for ports in [
        "", "6379/tcp", "53/udp, 8000-8002/tcp", "1->65535/sctp",
        "0.0.0.0:443->443/tcp, [::]:443->443/tcp, 53/udp",
        ":::9053->53/udp", "[2001:db8::2]:8000-8002->80-82/TCP",
        " 8080 -> 80 ", "127.0.0.1:65535->1/tcp",
    ] {
        let mut value = row(2);
        value["ports"] = json!(ports);
        let output = format!("{value}\n{END}").replace('>', r"\u003e");
        assert_eq!(decoded(&output)[0]["ports"], ports);
    }
}

#[test]
fn malformed_port_entry_rejects_even_a_mixed_list() {
    for invalid in [
        "", " ", "->", "->80/tcp", "8080->", "8080->/tcp", "1->1->2/tcp",
        "0->80/tcp", "1->65536/udp", "65536->1", "1->0", "9-8->1-2/tcp", "1-2->2-1/udp",
        "1->1-99999", "000001->2", "+1->2", "１->2", "1->-2", "80/tcp extra",
        "80", "80/icmp", "8080->80/", "8080->80/bad", "1->1/tcp/udp", "0/tcp", "81-80/tcp",
        "127.0.0.1:9080", "127.0.0.1:->80/tcp", ":80->80/tcp", "[::1:80->80/tcp",
        "999.0.0.1:80->80/tcp", "fixture-only:80->80/tcp", "1=>2/tcp", ", 80/tcp",
    ] {
        for ports in [format!("8443->443/tcp, {invalid}"), format!("{invalid}, 8443->443/tcp")] {
            let mut value = row(2);
            value["ports"] = json!(ports);
            rejected(&value.to_string());
        }
    }
}

#[test]
fn escaped_arrows_count_once_toward_the_decoded_port_limit() {
    let mut value = row(2);
    let prefix = "1->1/tcp, ".repeat(204);
    let exact = format!("{prefix}2->2/tcp");
    assert_eq!(exact.len(), 2048);
    value["ports"] = json!(exact);
    let output = format!("{value}\n{END}").replace('>', r"\u003e");
    assert_eq!(decoded(&output)[0]["ports"], exact);
    value["ports"] = json!(format!("{prefix}22->2/tcp"));
    rejected(&value.to_string().replace('>', r"\u003e"));
}

#[test]
fn duplicates_use_decoded_short_ids_not_names_or_row_positions() {
    let first = row(0xab);
    let second = row(3);
    let output = format!("{first}\n{second}\n{END}");
    let rows = decoded(&output);
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["id"], first["id"]);
    assert_eq!(rows[1]["id"], second["id"]);
    let mut duplicate = first.clone();
    duplicate["name"] = json!("different");
    let escaped = duplicate.to_string().replace("0000000000ab", r"0000000000\u0061b");
    for last in [first.to_string(), escaped] {
        let output = format!("{first}\n{second}\n{last}\n{END}");
        let error = Container::parse_output(&output, 0).unwrap_err();
        assert!(error.contains("重复 ID"));
        assert!(!error.contains("0000000000ab"));
    }
}

#[test]
fn single_wire_line_is_bounded_before_decoding_even_with_json_padding() {
    let line = row(2).to_string();
    let padded = format!("{{{}{}", " ".repeat(MAX_LINE - line.len()), &line[1..]);
    assert_eq!(padded.len(), MAX_LINE);
    assert_eq!(decoded(&format!("{padded}\n{END}"))[0]["id"], row(2)["id"]);
    for oversized in [format!("{padded} "), format!("{{ {}", &padded[1..])] {
        let output = format!("{}\n{oversized}\n{END}", row(1));
        let error = Container::parse_output(&output, 0).unwrap_err();
        assert!(error.contains("16 KiB"));
    }
}

#[test]
fn decoded_text_caps_count_utf8_bytes_independently_of_json_escapes() {
    for (field, limit, suffix) in [("name", 255, ""), ("image", 512, "演"), ("status", 256, "演")] {
        let mut value = row(2);
        let exact = "a".repeat(limit - suffix.len()) + suffix;
        value[field] = json!(exact);
        let output = format!("{value}\n{END}").replace('演', r"\u6f14");
        assert_eq!(decoded(&output)[0][field], exact);
        value[field] = json!(exact + "a");
        rejected(&value.to_string());
    }
}

#[test]
fn raw_and_json_escaped_controls_and_invisible_formats_are_rejected() {
    for control in [
        '\0', '\t', '\n', '\r', '\u{1b}', '\u{7f}', '\u{85}', '\u{61c}', '\u{200b}',
        '\u{200c}', '\u{200d}', '\u{200e}', '\u{200f}', '\u{2028}', '\u{2029}', '\u{202e}',
        '\u{2060}', '\u{2066}', '\u{2069}', '\u{feff}',
    ] {
        let escaped = format!("\\u{:04x}", u32::from(control));
        for field in ["id", "name", "image", "state", "status", "createdAt", "ports"] {
            let mut value = row(2);
            value[field] = json!(format!("{}MARK", value[field].as_str().unwrap()));
            let line = value.to_string();
            rejected(&line.replace("MARK", &control.to_string()));
            rejected(&line.replace("MARK", &escaped));
        }
    }
}

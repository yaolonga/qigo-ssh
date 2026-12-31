//! Synthetic Docker JSON lines only. Exercise the public parser without SSH.
use ops_ssh::Container;
use serde_json::{json, Value};

const END: &str = "HARBOR_DOCKER_END\n";
const STAMP: &str = "2024-02-29 23:59:59 -2359";
const MAX_OUTPUT: usize = 512 * 1024;
const MAX_LINE: usize = 16 * 1024;
const MAX_ROWS: usize = 2048;

fn row(id: usize) -> Value {
    json!({
        "id": format!("{id:012x}"),
        "name": "fixture-worker",
        "image": "example.invalid/仓库:v4",
        "state": "running",
        "status": "Up 4 hours",
        "createdAt": format!("{STAMP} UTC"),
        "ports": ""
    })
}

#[track_caller]
fn rejected(output: &str, code: i32) -> String {
    let error = Container::parse_output(output, code).unwrap_err();
    assert!(!error.contains("fixture-worker") && !error.contains("example.invalid"));
    error
}

#[track_caller]
fn reject_middle(line: &str) {
    rejected(&format!("{}\n{line}\n{}\n{END}", row(1), row(3)), 0);
}

#[track_caller]
fn decoded(line: &str) -> Value {
    let rows = Container::parse_output(&format!("{line}\n{END}"), 0).unwrap();
    assert_eq!(rows.len(), 1);
    json!(rows[0])
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|unit| format!("\\u{unit:04x}")).collect()
}

#[test]
fn khmer_and_hieroglyph_controls_fail_literal_and_escaped() {
    for code in (0x17b4..=0x17b5).chain(0x13430..=0x1343f) {
        let c = char::from_u32(code).unwrap();
        for field in ["image", "status", "createdAt"] {
            let mut value = row(2);
            value[field] = json!(format!("{}MARKend", value[field].as_str().unwrap()));
            let line = value.to_string();
            reject_middle(&line.replace("MARK", &c.to_string()));
            reject_middle(&line.replace("MARK", &escaped(c)));
        }
    }
}

#[test]
fn selectors_alone_cannot_supply_required_text_or_a_supplied_zone() {
    let selectors = (0x180b..=0x180d).chain([0x180f])
        .chain(0xfe00..=0xfe0f).chain(0xe0100..=0xe01ef);
    for code in selectors {
        let c = char::from_u32(code).unwrap();
        for (field, text) in [
            ("image", "MARK".to_owned()),
            ("status", " \u{3000}MARK ".to_owned()),
            ("createdAt", format!("{STAMP} MARK\u{a0}")),
        ] {
            let mut value = row(2);
            value[field] = json!(text);
            let line = value.to_string();
            reject_middle(&line.replace("MARK", &c.to_string()));
            reject_middle(&line.replace("MARK", &escaped(c)));
        }
    }
}

#[test]
fn selectors_with_text_survive_and_count_toward_decoded_byte_limits() {
    for (field, limit, prefix, suffix) in [
        ("image", 512, "仓库", "木\u{e01ef}"),
        ("status", 256, "\u{17b3}\u{17b6}\u{1342f}\u{13440}", "⚙\u{fe0f}"),
        ("createdAt", 64, &format!("{STAMP} ")[..], "ᠠ\u{180f}"),
    ] {
        let mut value = row(2);
        let text = format!("{prefix}{}{suffix}", "x".repeat(limit - prefix.len() - suffix.len()));
        assert_eq!(text.len(), limit);
        value[field] = json!("MARK");
        let line = value.to_string();
        let selector = suffix.chars().last().unwrap();
        let wire = text.replace(selector, &escaped(selector));
        assert_eq!(decoded(&line.replace("MARK", &wire))[field], text);
        reject_middle(&line.replace("MARK", &format!("{wire}x")));
    }
}

#[test]
fn explicit_exit_codes_take_priority_over_conflicting_diagnostics() {
    let data = format!("{}\nDOCKER: not found\npermission denied\ntimeout\n{END}", row(1));
    for (code, hint) in [(127, "找不到"), (126, "权限"), (124, "超时"), (255, "断开")] {
        let expected = rejected("", code);
        assert!(expected.contains(hint));
        assert_eq!(rejected(&data, code), expected);
    }
}

#[test]
fn invisible_prefixes_on_truncated_records_cannot_supply_diagnostics() {
    let mut value = row(2);
    value["status"] = json!("permission denied");
    let line = value.to_string();
    let cut = &line[..line.find("denied").unwrap() + "denied".len()];
    let diagnostic = "Cannot connect to the Docker daemon";
    let expected = rejected(diagnostic, 1);
    assert!(expected.contains("守护进程"));
    for prefix in ["\u{feff}", " \0\t", "\u{200b}", "\u{e0100} "] {
        assert_eq!(rejected(&format!("{prefix}{cut}"), 1), rejected("", 1));
        assert_eq!(rejected(&format!("{prefix}{line}\n{diagnostic}"), 1), expected);
        assert_eq!(rejected(&format!("{diagnostic}\n{prefix}{cut}"), 1), expected);
    }
}

#[test]
fn a_record_glued_to_a_diagnostic_cannot_override_its_prefix() {
    let mut value = row(2);
    value["status"] = json!("docker: not found");
    let line = value.to_string();
    let prefix = "Cannot connect to the Docker daemon ";
    let expected = rejected(prefix, 1);
    for record in [&line[..], &line[..line.len() - 2]] {
        assert_eq!(rejected(&format!("{prefix}{record}"), 1), expected);
        assert_eq!(rejected(&format!("warning: {record}"), 1), rejected("", 1));
        assert_eq!(rejected(&format!("permission {record}\ndenied"), 1), rejected("", 1));
    }
    assert!(rejected("template: {{.Unknown}}", 1).contains("模板"));
}

#[test]
fn a_damaged_interior_of_the_empty_marker_never_clears_the_snapshot() {
    assert!(Container::parse_output(END, 0).unwrap().is_empty());
    for i in 1..END.len() {
        let (head, tail) = END.split_at(i);
        rejected(&format!("{head}{}", &tail[1..]), 0);
        for insertion in ["\0", "\n", "\u{13430}", "\u{fe0f}", r"\u000a"] {
            let broken = format!("{head}{insertion}{tail}");
            rejected(&broken, 0);
            rejected(&format!("{}\n{broken}", row(2)), 0);
        }
    }
}

#[test]
fn binding_addresses_check_numeric_components_before_accepting_equal_ranges() {
    let mut value = row(2);
    for (address, valid) in [
        ("192.0.2.255", true),
        ("[::ffff:192.0.2.255]", true),
        ("[2001:db8::ffff]", true),
        ("[2001:db8::10000]", false),
        ("[2001:db8::-1]", false),
        ("[2001:db8::00001]", false),
        ("[2001:db8::１２]", false),
    ] {
        let ports = format!("53/udp, {address}:65534-65535->1-2/tcp, 80/tcp");
        value["ports"] = json!(ports);
        let line = value.to_string();
        if valid {
            assert_eq!(decoded(&line)["ports"], ports);
        } else {
            reject_middle(&line);
        }
    }
    for octet in ["-1", "-0", "256", "0255", "18446744073709551616", "２５５"] {
        for address in [format!("192.0.2.{octet}"), format!("[::ffff:192.0.2.{octet}]")] {
            value["ports"] = json!(format!("53/udp, {address}:65535->1/tcp"));
            reject_middle(&value.to_string().replace('.', r"\u002e"));
        }
    }
}

// Distribute JSON padding across later rows so the aggregate stays at the
// exact byte limit even when the first line or the row count changes.
fn full_output(first: &Value, first_len: usize, count: usize) -> String {
    let mut data = String::with_capacity(MAX_OUTPUT);
    for id in 1..=count {
        let (line, len) = if id == 1 {
            (first.to_string(), first_len)
        } else {
            let available = MAX_OUTPUT - END.len() - data.len();
            let len = available / (count - id + 1) - 1;
            assert!(len < MAX_LINE);
            (row(id).to_string(), len)
        };
        assert!(line.len() <= len);
        data.push_str(&line);
        data.extend(std::iter::repeat_n(' ', len - line.len()));
        data.push('\n');
    }
    data.push_str(END);
    assert_eq!(data.len(), MAX_OUTPUT);
    data
}

#[test]
fn independent_caps_when_rows_wire_bytes_and_ports_are_all_full() {
    let mut first = row(1);
    let ports = format!("{}1234/tcp", "1/tcp,".repeat(340));
    assert_eq!(ports.len(), 2048);
    first["ports"] = json!(ports);
    let mut data = full_output(&first, MAX_LINE, MAX_ROWS);
    let rows = Container::parse_output(&data, 0).unwrap();
    assert_eq!(rows.len(), MAX_ROWS);
    assert_eq!(json!(rows[0])["ports"], ports);
    assert_eq!(json!(rows[MAX_ROWS - 1])["id"], row(MAX_ROWS)["id"]);

    data.insert(data.len() - END.len() - 1, ' ');
    assert_eq!(data.len(), MAX_OUTPUT + 1);
    assert!(rejected(&data, 0).contains("512 KiB"));
    assert!(rejected(&full_output(&first, MAX_LINE + 1, MAX_ROWS), 0).contains("16 KiB"));
    assert!(rejected(&full_output(&first, MAX_LINE, MAX_ROWS + 1), 0).contains("2048"));

    first["ports"] = json!(ports.replace("1234/tcp", "12345/tcp"));
    assert!(rejected(&full_output(&first, MAX_LINE, MAX_ROWS), 0).contains("容器字段"));
}

#[test]
fn duplicate_at_all_wire_limits_differs_from_repeated_display_entries() {
    let mut first = row(MAX_ROWS);
    first["name"] = json!("renamed");
    first["state"] = json!("exited");
    first["ports"] = json!("53/udp, 53/udp");
    let data = full_output(&first, MAX_LINE, MAX_ROWS);
    let error = rejected(&data, 0);
    assert!(error.contains("重复 ID") && !error.contains("renamed"));
    let unique = data.replacen(first["id"].as_str().unwrap(), "ffffffffffff", 1);
    let rows = Container::parse_output(&unique, 0).unwrap();
    assert_eq!(rows.len(), MAX_ROWS);
    assert_eq!(json!(rows[0])["ports"], first["ports"]);
    assert_eq!(json!(rows[0])["group"], "stopped");
}

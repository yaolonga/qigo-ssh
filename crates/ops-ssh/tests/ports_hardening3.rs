//! In-memory replies to the fixed ss query. No command or SSH session.
use ops_ssh::ListeningPort;
use serde_json::json;

const END: &str = "HARBOR_PORTS_END\n";
const TCP: &str = "tcp LISTEN 0 32 192.0.2.8:443 0.0.0.0:*";
const UDP: &str = "udp UNCONN 0 0 [::]:53 [::]:*";
const INVALID: &str = "监听端口列表格式异常或字段超限，请检查远端 iproute2 的 ss 版本";

fn with_owner(name: &str) -> String {
    format!(r#"{TCP} users:(("{name}",pid=42,fd=3))"#)
}

fn sockets(data: &str) -> Vec<ListeningPort> {
    ListeningPort::parse_output(&format!("{data}\n{END}"), 0).unwrap()
}

#[track_caller]
fn reject(row: &str) {
    let reply = format!("{TCP}\n{row}\n{UDP}\n{END}");
    assert_eq!(ListeningPort::parse_output(&reply, 0).err().as_deref(), Some(INVALID));
}

#[test]
fn formatting_controls_cannot_hide_a_second_spelling_of_an_owner() {
    for c in ['\u{034f}', '\u{e0001}'].into_iter()
        .chain('\u{1d173}'..='\u{1d17a}')
        .chain('\u{e0020}'..='\u{e007f}')
    {
        reject(&format!(
            r#"{UDP} users:(("代理",pid=8,fd=1),("代{c}理",pid=8,fd=2))"#
        ));
    }
}

#[test]
fn selectors_need_other_text_but_do_not_change_its_bytes() {
    for c in ('\u{180b}'..='\u{180d}').chain(['\u{180f}'])
        .chain('\u{fe00}'..='\u{fe0f}')
        .chain('\u{e0100}'..='\u{e01ef}')
    {
        reject(&with_owner(&format!("\u{3000}\u{200c}{c}\u{200d} ")));
    }
    let name = "ᠠ\u{180b} 文\u{e0100} 🏳\u{fe0f}\u{200d}🌈 e\u{034e}\u{0350} \u{1d172}\u{1d17b}";
    assert_eq!(json!(sockets(&with_owner(name)))[0]["processes"][0]["name"], name);
}

#[test]
fn owner_phrases_in_complete_or_truncated_rows_do_not_classify_a_failure() {
    let generic = ListeningPort::parse_output("", 1).unwrap_err();
    for phrase in [
        "ss: not found", "ss: command not found", "permission denied",
        "operation not permitted", "timed out", "connection closed", "broken pipe",
    ] {
        let complete = format!("  {}\n{END}", with_owner(phrase));
        let partial = format!("{TCP}\n  udp    UNCONN 0 0 *:53 *:* users:((\"代理 {phrase}");
        for reply in [complete, partial] {
            assert_eq!(ListeningPort::parse_output(&reply, 1).unwrap_err(), generic);
        }
    }
}

#[test]
fn known_exit_codes_override_conflicting_text_but_other_codes_use_diagnostic_lines() {
    for (code, diagnostic, expected) in [
        (124, "read: TIMED OUT", "读取监听端口超时，请稍后手动刷新"),
        (126, "ss: users:(): Operation not permitted", "没有权限查询监听端口，请检查当前账号权限"),
        (127, "sh: ss: command not found", "远端找不到 ss 命令，请检查 iproute2 安装和命令路径"),
        (255, "write: Broken pipe", "连接已断开，请重新连接"),
    ] {
        let conflict = "ss: not found\npermission denied\ntimed out\nconnection closed\n";
        assert_eq!(ListeningPort::parse_output(conflict, code).unwrap_err(), expected);
        let reply = format!("{}\n{diagnostic}\n{UDP}\n", with_owner("ss: not found"));
        assert_eq!(ListeningPort::parse_output(&reply, 1).unwrap_err(), expected);
    }
}

#[test]
fn empty_replies_and_invisible_marker_padding_cannot_clear_a_snapshot() {
    for code in [i32::MIN, -1, 256, i32::MAX] {
        let error = ListeningPort::parse_output("", code).unwrap_err();
        assert_eq!(ListeningPort::parse_output(END, code).unwrap_err(), error);
    }
    for pad in ["\0", "\u{feff}", "\u{85}", "\u{2028}", "\u{3000}", "\u{e0100}"] {
        for reply in [
            format!("{pad}{END}"), format!("{pad}\n{END}"),
            format!("{END}{pad}"), format!("{TCP}\n{pad}{END}"),
        ] {
            assert!(ListeningPort::parse_output(&reply, 0).is_err());
        }
    }
    assert!(ListeningPort::parse_output(END, 0).unwrap().is_empty());
}

#[test]
fn repeated_or_spliced_owner_fields_cannot_complete_a_truncated_record() {
    let owner = r#"("代理",pid=42,fd=3)"#;
    for tail in [
        r#"("代理",pid=42,pid=42,fd=3)"#,
        r#"("代理",pid=42,fd=3,fd=3)"#,
        r#"("代理",fd=3,pid=42)"#,
        r#"("代理",pid=42,fd=3)) users:(("代理",pid=42,fd=3)"#,
        r#"("代理",pid=42,fd=3),("代理",pid=42,fd="#,
    ] {
        reject(&format!("{TCP} users:({owner},{tail})"));
    }
    let partial = format!("{UDP} users:({owner},(\"中断");
    for suffix in [END, TCP, "ss: timed out", "HARBOR_PORTS_\nEND"] {
        reject(&format!("{partial}{suffix}"));
    }
}

fn numeric_row([recv, send, port, pid, fd]: [&str; 5]) -> String {
    format!(r#"tcp LISTEN {recv} {send} *:{port} *:* users:(("边界",pid={pid},fd={fd}))"#)
}

#[test]
fn numeric_limits_and_digit_counts_are_checked_before_narrowing() {
    let max = ["4294967295", "4294967295", "65535", "2147483647", "4294967295"];
    let padded = ["0000000000", "0000000001", "00001", "0000000001", "0000000000"];
    let rows = json!(sockets(&format!("{}\n{}", numeric_row(max), numeric_row(padded))));
    assert_eq!(rows[0]["processes"], json!([{"name":"边界","pid":2147483647}]));
    assert_eq!(rows[1]["processes"], json!([{"name":"边界","pid":1}]));

    let huge = "0".repeat(12 * 1024) + "1";
    for i in 0..max.len() {
        let overflow = (max[i].parse::<u64>().unwrap() + 1).to_string();
        let extra_digit = format!("0{}", padded[i]);
        for value in [
            &overflow[..], &extra_digit, &huge, "18446744073709551616", "-0", "-1", "+0", "+1",
            "\u{2212}1", "1\u{0660}", "1\x1f", "1\u{9f}", "",
        ] {
            let mut fields = max;
            fields[i] = value;
            reject(&numeric_row(fields));
        }
    }
}

#[test]
fn scoped_ipv6_cannot_use_the_address_budget_to_extend_the_interface() {
    let host = "ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255";
    for size in [15, 16, 17] {
        let zone = "v".repeat(size);
        for address in [format!("[{host}%{zone}]"), format!("[{host}]%{zone}")] {
            assert_eq!(address.len(), 48 + size);
            let row = format!("udp UNCONN 0 0 {address}:53 [::]:*");
            if size == 15 {
                assert_eq!(json!(sockets(&row))[0]["address"], address);
            } else {
                reject(&row);
            }
        }
    }
}

#[test]
fn the_last_descriptor_is_validated_even_when_it_would_be_a_duplicate() {
    let name = format!("{}文\u{e0100}", "🦀".repeat(62));
    assert_eq!(name.len(), 255);
    let mut entries = vec![format!(r#"("{name}",pid=42,fd=0)"#)];
    entries.extend((1..=254).map(|pid| format!(r#"("辅助",pid={pid},fd=1)"#)));
    let prefix = format!("{TCP} users:({},", entries.join(","));
    let last = |value: &str| format!(r#"("{value}",pid=0000000042,fd=4294967295)"#);
    let row = format!("{prefix}{})", last(&name));
    let rows = json!(sockets(&format!("{row}\n{row}")));
    assert_eq!(rows[0], rows[1]);
    let owners = rows[0]["processes"].as_array().unwrap();
    assert_eq!(owners.len(), 255);
    assert!(owners.contains(&json!({"name":name,"pid":42})));
    reject(&format!("{prefix}{})", last(&format!("{name}x"))));
    reject(&format!("{prefix},{})", last(&name)));
    reject(&format!("{prefix}{},{})", last(&name), last(&name)));
}

#[test]
fn socket_line_and_snapshot_limits_can_be_reached_together() {
    const LINE: usize = 32 * 1024;
    const TOTAL: usize = 512 * 1024;
    let parse = |count: usize, line: usize, total: usize| {
        let mut data = format!("{UDP:<238}\n").repeat(count - 1);
        // Absorb the difference in the first row to vary one limit at a time.
        let padding = total - data.len() - line - 1 - END.len();
        data.insert_str(0, &" ".repeat(padding));
        let last = with_owner("最后一项");
        data.push_str(&last);
        data.push_str(&" ".repeat(line - last.len()));
        data.push('\n');
        data.push_str(END);
        assert_eq!(data.len(), total);
        ListeningPort::parse_output(&data, 0)
    };
    let rows = parse(2048, LINE, TOTAL).unwrap();
    assert_eq!(rows.len(), 2048);
    assert_eq!(json!(rows.last())["processes"][0]["name"], "最后一项");

    assert!(parse(2048, LINE, TOTAL + 1).unwrap_err().contains("512 KiB"));
    assert!(parse(2049, LINE, TOTAL).unwrap_err().contains("2048"));
    assert_eq!(parse(2048, LINE + 1, TOTAL).unwrap_err(), INVALID);
}

//! Synthetic replies to the fixed ss query. No command, socket or SSH session.
use ops_ssh::ListeningPort;
use serde_json::{json, Value};

const END: &str = "HARBOR_PORTS_END\n";
const TCP: &str = "tcp LISTEN 0 128 192.0.2.5:443 0.0.0.0:*";
const UDP: &str = "udp UNCONN 0 0 [::]:53 [::]:*";

fn rows(data: &str) -> Value {
    json!(ListeningPort::parse_output(&format!("{data}\n{END}"), 0).unwrap())
}

// A bad row must not be skipped or yield a partial snapshot.
fn reject(row: &str) {
    let output = format!("{TCP}\n{row}\n{UDP}\n{END}");
    let error = ListeningPort::parse_output(&output, 0).unwrap_err();
    assert_eq!(error, "监听端口列表格式异常或字段超限，请检查远端 iproute2 的 ss 版本");
}

#[test]
fn only_a_successful_marker_alone_means_zero_sockets() {
    assert!(ListeningPort::parse_output(END, 0).unwrap().is_empty());
    assert!(ListeningPort::parse_output(END, 1).is_err());
    for output in ["", " ", "\n", END.trim_end(), "HARBOR_PORTS_END\r\n"] {
        assert!(ListeningPort::parse_output(output, 0).is_err());
    }
    for output in [
        format!("\n{END}"),
        format!("{TCP}\n"),
        format!("{TCP}{END}"),
        format!("{TCP}\n{END}{END}"),
        format!("{TCP}\n{END}warning\n"),
    ] {
        assert!(ListeningPort::parse_output(&output, 0).is_err());
    }
}

#[test]
fn ss_headers_and_netstat_output_are_never_socket_rows() {
    for line in [
        "Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
        "Proto Recv-Q Send-Q Local Address Foreign Address State PID/Program name",
        "tcp 0 0 0.0.0.0:80 0.0.0.0:* LISTEN 7/demo",
        "udp6 0 0 :::53 :::* -",
    ] {
        assert!(ListeningPort::parse_output(&format!("{line}\n{END}"), 0).is_err());
        reject(line);
    }
}

#[test]
fn requires_listening_state_decimal_queues_and_wildcard_peer() {
    for pair in [
        "tcp ESTAB", "tcp UNCONN", "udp LISTEN", "udp ESTAB", "raw UNCONN",
        "TCP LISTEN", "tcp6 LISTEN",
    ] {
        reject(&format!("{pair} 0 0 *:80 *:*"));
    }
    for queues in ["-1 0", "0 +1", "0 １", "4294967296 0", "0 00000000000"] {
        reject(&format!("tcp LISTEN {queues} *:80 *:*"));
    }
    for peer in ["", "bad:*", "192.0.2.9:*", "[::1]:*", "*:0", "0.0.0.0:80"] {
        reject(&format!("udp UNCONN 0 0 *:80 {peer}"));
    }
    assert_eq!(rows("  udp  UNCONN  4294967295  0  :::53  :::*  "), json!([
        {"protocol":"udp","address":"::","port":53,"processes":[]}
    ]));
}

#[test]
fn keeps_original_ipv4_ipv6_and_wildcard_bindings_including_scopes() {
    for address in [
        "*", "*%eth0", "0.0.0.0", "127.0.0.53%lo", "192.0.2.1", "::1", "[::]",
        "[::ffff:127.0.0.1]", "2001:DB8::5", "[fe80::1%ens3.7]", "[fe80::1]%veth-0@if7",
        "fe80::1%123456789012345",
    ] {
        let data = format!("tcp LISTEN 0 8 {address}:80 *:*");
        assert_eq!(rows(&data), json!([
            {"protocol":"tcp","address":address,"port":80,"processes":[]}
        ]));
    }
}

#[test]
fn rejects_bad_hosts_brackets_and_interface_suffixes() {
    for address in [
        "", "demo.invalid", "192.0.2.256", "[127.0.0.1]", "[::1", "::1]", "[::1]x",
        "fe80::1%", "[::1%lo]%eth0", "*%eth/0", "127.0.0.1%a%b", "fe80::1%1234567890123456",
        "*%.", "[fe80::1%..]", "[fe80::1]%.",
    ] {
        reject(&format!("tcp LISTEN 0 8 {address}:80 *:*"));
    }
}

#[test]
fn local_port_is_one_to_65535_in_at_most_five_ascii_digits() {
    for (binding, peer) in [("0.0.0.0", "0.0.0.0"), ("[::]", "[::]")] {
        let row = |port: &str| format!("udp UNCONN 0 0 {binding}:{port} {peer}:*");
        for (text, number) in [("1", 1), ("00053", 53), ("65535", 65535)] {
            assert_eq!(rows(&row(text))[0]["port"], number);
        }
        for bad in ["", "*", "0", "00000", "65536", "99999", "000001", "-1", "+1", "８０", "ssh"] {
            reject(&row(bad));
        }
    }
}

#[test]
fn preserves_repeated_sockets_but_merges_same_pid_and_name_per_socket() {
    let shared = format!(
        r#"{TCP} users:(("worker",pid=9,fd=4),("demo",pid=2,fd=3),("worker",pid=9,fd=7),("alias",pid=9,fd=8),("worker",pid=2,fd=5))"#
    );
    let data = rows(&format!("{shared}\n{UDP}\n{shared}\n{TCP}"));
    assert_eq!(data[0], json!({
        "protocol":"tcp","address":"192.0.2.5","port":443,
        "processes":[{"pid":2,"name":"demo"},{"pid":2,"name":"worker"},
                     {"pid":9,"name":"alias"},{"pid":9,"name":"worker"}]
    }));
    assert_eq!(data[1], json!({"protocol":"udp","address":"[::]","port":53,"processes":[]}));
    assert_eq!(data[2], data[0]);
    assert_eq!(data[3], json!({"protocol":"tcp","address":"192.0.2.5","port":443,"processes":[]}));
    assert_eq!(data.as_array().unwrap().len(), 4);
}

fn with_owner(name: &str) -> String {
    format!(r#"{TCP}   users:(("{name}",pid=7,fd=0))  "#)
}

#[test]
fn quoted_names_keep_spaces_punctuation_and_unicode_without_normalization() {
    for name in [
        "  网关  worker, (试用)  ", "服务,pid=1,fd=2", "e\u{301} 🧑‍💻", "می\u{200c}روم",
    ] {
        assert_eq!(rows(&with_owner(name))[0]["processes"], json!([{"name":name,"pid":7}]));
    }
    let limit = "测".repeat(85);
    assert_eq!(rows(&with_owner(&limit))[0]["processes"][0]["name"], limit);
    reject(&with_owner(&(limit + "a")));
}

#[test]
fn rejects_incomplete_or_invalid_owners_even_after_a_valid_owner() {
    for name in ["", " \u{3000} ", "bad\"quote"] {
        reject(&with_owner(name));
    }
    for tail in [
        r#"("bad",pid=0,fd=0)"#, r#"("bad",pid=2147483648,fd=1)"#,
        r#"("bad",pid=3,fd=-1)"#, r#"("bad",pid=3,fd=4294967296)"#,
        r#"("bad",pid=3)"#, r#"("bad",pid=3,fd=1"#, "",
    ] {
        reject(&format!(r#"{UDP} users:(("ok",pid=2,fd=1),{tail})"#));
    }
}

#[test]
fn owner_limit_counts_descriptors_before_deduplication() {
    let entries = (0..256).map(|fd| format!(r#"("demo",pid=1,fd={fd})"#))
        .collect::<Vec<_>>().join(",");
    let row = format!("{UDP} users:({entries})");
    assert_eq!(rows(&row)[0]["processes"], json!([{"name":"demo","pid":1}]));
    reject(&format!(r#"{UDP} users:({entries},("demo",pid=1,fd=256))"#));
}

#[test]
fn rejects_controls_in_names_columns_and_padding() {
    for c in [
        '\0', '\t', '\n', '\r', '\x1b', '\x7f', '\u{85}', '\u{061c}', '\u{200e}',
        '\u{200f}', '\u{2028}', '\u{2029}', '\u{202e}', '\u{2066}', '\u{2069}',
    ] {
        reject(&with_owner(&format!("demo{c}worker")));
        reject(&format!("tcp{c} LISTEN 0 0 *:80 *:*"));
        reject(&format!("{UDP}{c} "));
    }
}

#[test]
fn rejects_invisible_separators_and_joiner_only_names() {
    for name in ["a\u{200b}b", "a\u{2060}b", "a\u{feff}b", " \u{200d}\u{200c} "] {
        reject(&with_owner(name));
    }
}

#[test]
fn line_limit_counts_utf8_bytes_and_padding_before_trimming() {
    let mut line = with_owner("示例");
    line.push_str(&" ".repeat(32 * 1024 - line.len()));
    assert_eq!(rows(&line)[0]["processes"][0]["name"], "示例");
    line.push(' ');
    reject(&line);
}

#[test]
fn output_limit_includes_lf_and_marker_independently_of_socket_count() {
    let mut output = format!("{TCP:<32767}\n").repeat(15);
    let last = 32767 - END.len();
    output.push_str(&format!("{UDP:<last$}\n{END}"));
    assert_eq!(output.len(), 512 * 1024);
    assert_eq!(ListeningPort::parse_output(&output, 0).unwrap().len(), 16);
    output.insert(0, ' ');
    assert!(ListeningPort::parse_output(&output, 0).unwrap_err().contains("512 KiB"));

    let data = format!("{UDP}\n").repeat(2048);
    assert_eq!(ListeningPort::parse_output(&format!("{data}{END}"), 0).unwrap().len(), 2048);
    assert!(ListeningPort::parse_output(&format!("{data}{TCP}\n{END}"), 0)
        .unwrap_err().contains("2048"));
}

#[test]
fn failed_queries_never_echo_remote_fields_or_diagnostics() {
    let output = format!("{}\n{END}", with_owner("demo worker"));
    for code in [1, 124, 126, 127, 255] {
        let expected = ListeningPort::parse_output("", code).unwrap_err();
        assert_eq!(ListeningPort::parse_output(&output, code).unwrap_err(), expected);
    }
    let error = ListeningPort::parse_output("ss: permission denied (demo worker)", 1).unwrap_err();
    assert_eq!(error, "没有权限查询监听端口，请检查当前账号权限");
}

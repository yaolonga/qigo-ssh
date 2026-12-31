//! UTF-8 fixtures for the fixed ss reply. No command or SSH connection.
use ops_ssh::ListeningPort;
use serde_json::json;

const END: &str = "HARBOR_PORTS_END\n";
const TCP: &str = "tcp LISTEN 0 32 [2001:db8::7]:443 [::]:*";
const UDP: &str = "udp UNCONN 0 0 [2001:db8::7]:443 [::]:*";

fn sockets(data: &str) -> Vec<ListeningPort> {
    ListeningPort::parse_output(&format!("{data}\n{END}"), 0).unwrap()
}

fn reject(line: &str) {
    let reply = format!("{TCP}\n{line}\n{UDP}\n{END}");
    assert_eq!(
        ListeningPort::parse_output(&reply, 0).unwrap_err(),
        "监听端口列表格式异常或字段超限，请检查远端 iproute2 的 ss 版本",
        "{line:?}"
    );
}

#[test]
fn separates_the_port_after_compression_embedded_ipv4_and_scope() {
    for address in [
        "2001:db8::",
        "[2001:0DB8:0:0:0:0:0:0007]",
        "::FFFF:192.0.2.7",
        "[fe80::A%veth.5@if8]",
        "[ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255]%123456789012345",
    ] {
        let rows = sockets(&format!("tcp LISTEN 0 1 {address}:00001 :::*"));
        assert_eq!(json!(rows)[0]["address"], address);
        assert_eq!(json!(rows)[0]["port"], 1);
    }
}

#[test]
fn malformed_ipv6_or_scope_cannot_be_consumed_as_part_of_the_port() {
    for endpoint in [
        "[::1:443]", "[2001:db8::7]443", "[::]:443%lo", "2001:db8::443",
        "2001::db8::7:443", "[1:2:3:4:5:6:7:8:9]:443", "[::ffff:192.0.2.256]:443",
        "[fe80::7%eth0]%eth0:443", "[fe80::7]%eth0%lo:443", "fe80::7%eth0:44:3",
    ] {
        reject(&format!("tcp LISTEN 0 1 {endpoint} [::]:*"));
    }
}

#[test]
fn port_range_transitions_and_digit_width_are_independent() {
    for port in [1023, 1024, 49151, 49152, 65534, 65535] {
        let rows = sockets(&format!("udp UNCONN 0 0 fe80::a%lo:{port:05} :::*"));
        assert_eq!(json!(rows)[0]["port"], port);
    }
    for port in ["000000", "065535", "65536", "6553６", "1_024", "0x50", "4\u{a0}43"] {
        reject(&format!("udp UNCONN 0 0 fe80::a%lo:{port} :::*"));
    }
}

#[test]
fn unknown_protocols_do_not_inherit_a_matching_socket_state_or_endpoint() {
    for protocol in ["sctp", "udplite", "udp6", "mptcp", "Tcp", "tсp", "u\u{200b}dp"] {
        for state in ["LISTEN", "UNCONN"] {
            reject(&format!("{protocol} {state} 0 0 [2001:db8::7]:443 [::]:*"));
        }
    }
}

#[test]
fn quoted_punctuation_and_unicode_spaces_survive_descriptor_deduplication() {
    let name = " \u{3000}代理\u{a0}  ),(,pid=1,fd=2 HARBOR_PORTS_END 👩‍💻 ";
    let data = format!(
        r#"{TCP} users:(("{name}",pid=00007,fd=1),("é",pid=7,fd=2),("{name}",pid=7,fd=3),("é",pid=7,fd=4))"#
    );
    assert_eq!(
        json!(sockets(&data))[0]["processes"],
        json!([{"name":name,"pid":7},{"name":"e\u{301}","pid":7},{"name":"é","pid":7}])
    );
}

#[test]
fn invisible_formatting_cannot_disguise_a_duplicate_owner() {
    for c in [
        '\u{ad}', '\u{180e}', '\u{2061}', '\u{2062}', '\u{2063}', '\u{2064}',
        '\u{206a}', '\u{206b}', '\u{206c}', '\u{206d}', '\u{206e}', '\u{206f}',
        '\u{fff9}', '\u{fffa}', '\u{fffb}',
    ] {
        reject(&format!(
            r#"{TCP} users:(("网关",pid=7,fd=0),("网{c}关",pid=7,fd=1))"#
        ));
    }
}

#[test]
fn empty_and_populated_replies_need_every_byte_of_the_final_marker() {
    let row = format!("{TCP}\n");
    for data in ["", row.as_str()] {
        for cut in 0..END.len() {
            let reply = format!("{data}{}", &END[..cut]);
            assert_eq!(
                ListeningPort::parse_output(&reply, 0).unwrap_err(),
                "未收到完整的监听端口列表，请检查远端命令或连接状态"
            );
        }
        let reply = format!("{data}{END}");
        assert_eq!(ListeningPort::parse_output(&reply, 0).unwrap().is_empty(), data.is_empty());
    }
}

#[test]
fn every_utf8_cut_in_the_last_row_is_checked_even_with_a_complete_marker() {
    let row = format!(r#"{TCP} users:(("测试 👩‍💻",pid=9,fd=2),("worker",pid=8,fd=3))"#);
    for (cut, _) in row.char_indices() {
        let prefix = &row[..cut];
        if prefix.trim_end_matches(' ') == TCP {
            // A complete peer plus optional padding is valid without visible owners.
            assert_eq!(json!(sockets(prefix))[0]["processes"], json!([]));
        } else {
            reject(prefix);
        }
        if !prefix.is_empty() {
            let reply = format!("{UDP}\n{prefix}{END}");
            assert!(ListeningPort::parse_output(&reply, 0).is_err());
        }
    }
}

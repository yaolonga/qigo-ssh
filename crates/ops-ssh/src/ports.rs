//! A single non-interactive iproute2 ss query. A zero-row reply still needs
//! both a successful exit and the marker, so a lost stream cannot mean zero.
use crate::{contains_text_controls, Remote, Result};
use serde::Serialize;
use std::net::IpAddr;

const COLLECT: &str = r"env LC_ALL=C ss -H -O -l -n -t -u -p && printf 'HARBOR_PORTS_END\n'";
const END: &str = "HARBOR_PORTS_END\n";
const MAX_OUTPUT: u64 = 512 * 1024;
const MAX_SOCKETS: usize = 2048;
const MAX_LINE: usize = 32 * 1024;
const MAX_OWNERS: usize = 256;
const INVALID: &str = "监听端口列表格式异常或字段超限，请检查远端 iproute2 的 ss 版本";

#[derive(Debug, Serialize)]
pub struct ListeningPort {
    protocol: &'static str,
    address: String,
    port: u16,
    processes: Vec<Owner>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
struct Owner {
    name: String,
    pid: u32,
}

impl Remote {
    pub fn list_ports(&self) -> Result<Vec<ListeningPort>> {
        let (output, code) = self.run_with_reader(COLLECT, |channel| read_output(channel))?;
        parse(&output, code)
    }
}

fn read_output(reader: impl std::io::Read) -> Result<String> {
    String::from_utf8(ops_core::limited_bytes(reader, MAX_OUTPUT)?).map_err(|_| INVALID.into())
}

fn failure(output: &str, code: i32) -> &'static str {
    let text = output.to_ascii_lowercase();
    if code == 127 || text.contains("ss: not found") || text.contains("ss: command not found") {
        "远端找不到 ss 命令，请检查 iproute2 安装和命令路径"
    } else if code == 126 || text.contains("permission denied") || text.contains("operation not permitted") {
        "没有权限查询监听端口，请检查当前账号权限"
    } else if code == 124 || text.contains("timed out") {
        "读取监听端口超时，请稍后手动刷新"
    } else if code == 255 || text.contains("connection closed") || text.contains("broken pipe") {
        "连接已断开，请重新连接"
    } else {
        "查询监听端口失败，请确认远端为 Linux 且支持 iproute2 的 ss 命令"
    }
}

fn decimal(value: &str, max_digits: usize) -> Option<u32> {
    if value.len() > max_digits || !value.bytes().all(|b| b.is_ascii_digit()) { return None; }
    value.parse().ok()
}

// Keep ss notation, including [IPv6], the wildcard and optional interface.
// Some versions put the scope outside the brackets, others inside.
fn address(text: &str) -> bool {
    if text.len() > 64 { return false; }
    fn zone_ok(zone: &str) -> bool {
        !zone.is_empty() && zone.len() <= 15 &&
            zone.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-@".contains(&b))
    }
    fn split_zone(value: &str) -> Option<&str> {
        match value.split_once('%') {
            Some((host, zone)) if zone_ok(zone) => Some(host),
            Some(_) => None,
            None => Some(value),
        }
    }
    if let Some(s) = text.strip_prefix('[') {
        let Some((host, suffix)) = s.split_once(']') else { return false; };
        let host = if suffix.is_empty() {
            split_zone(host)
        } else {
            suffix.strip_prefix('%').filter(|zone| zone_ok(zone)).map(|_| host)
        };
        return host.is_some_and(|h| h.parse::<std::net::Ipv6Addr>().is_ok());
    }
    split_zone(text).is_some_and(|host| host == "*" || host.parse::<IpAddr>().is_ok())
}

// With -p an inaccessible process produces no users: field. A present field
// must be complete. Keep all visible owners but never expose fd or raw text.
fn owners(field: &str) -> Option<Vec<Owner>> {
    if field.is_empty() { return Some(Vec::new()); }
    let mut rest = field.strip_prefix("users:(")?.strip_suffix(')')?;
    let mut result = Vec::new();
    for _ in 0..MAX_OWNERS {
        let (name, tail) = rest.strip_prefix("(\"")?.split_once("\",pid=")?;
        if name.len() > 255 || name.trim().is_empty() || name.contains('"') { return None; }
        let (pid, tail) = tail.split_once(",fd=")?;
        let pid = decimal(pid, 10)?;
        if pid == 0 || pid > i32::MAX as u32 { return None; }
        let (fd, tail) = tail.split_once(')')?;
        decimal(fd, 10)?;
        result.push(Owner { name: name.into(), pid });
        if tail.is_empty() {
            // Several file descriptors may refer to the same socket.
            result.sort_unstable_by(|a, b| (a.pid, &a.name).cmp(&(b.pid, &b.name)));
            result.dedup();
            return Some(result);
        }
        rest = tail.strip_prefix(',')?;
    }
    None
}

fn parse_row(line: &str) -> Option<ListeningPort> {
    if line.len() > MAX_LINE || contains_text_controls(line) { return None; }
    // Consume only the six fixed columns. Quoted process names can contain
    // spaces and commas, and ss pads its last column with ASCII spaces.
    let mut rest = line.trim_matches(' ');
    let mut column = || {
        let (value, tail) = rest.split_once(' ').unwrap_or((rest, ""));
        rest = tail.trim_start_matches(' ');
        value
    };
    let protocol = match (column(), column()) {
        ("tcp", "LISTEN") => "tcp",
        ("udp", "UNCONN") => "udp",
        _ => return None,
    };
    decimal(column(), 10)?;
    decimal(column(), 10)?;
    let (local, value) = column().rsplit_once(':')?;
    let port = u16::try_from(decimal(value, 5)?).ok()?;
    let peer = column().strip_suffix(":*")?;
    if port == 0 || !address(local) || !matches!(peer, "*" | "0.0.0.0" | "[::]" | "::") {
        return None;
    }
    Some(ListeningPort { protocol, address: local.into(), port, processes: owners(rest)? })
}

fn parse(output: &str, code: i32) -> Result<Vec<ListeningPort>> {
    if output.len() as u64 > MAX_OUTPUT { return Err("监听端口列表超过 512 KiB 限制".into()); }
    if code != 0 { return Err(failure(output, code).into()); }
    let data = output.strip_suffix(END).ok_or("未收到完整的监听端口列表，请检查远端命令或连接状态")?;
    if !data.is_empty() && !data.ends_with('\n') { return Err(INVALID.into()); }
    let mut rows = Vec::new();
    for line in data.split_terminator('\n') {
        if rows.len() >= MAX_SOCKETS { return Err("监听端口列表超过 2048 项限制".into()); }
        rows.push(parse_row(line).ok_or(INVALID)?);
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const TCP: &str = "tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:*";
    const UDP: &str = "udp UNCONN 0 0 [::]:53 [::]:*";

    fn reject(line: &str) {
        let output = format!("{TCP}\n{line}\n{UDP}\n{END}");
        assert!(parse(&output, 0).is_err(), "{line:?}");
    }

    #[test]
    fn fixed_query_stays_outside_the_generic_command_allowlist() {
        assert_eq!(COLLECT, r"env LC_ALL=C ss -H -O -l -n -t -u -p && printf 'HARBOR_PORTS_END\n'");
        for cmd in [COLLECT, "ss", "ss -lntu", "ss -lntup"] {
            assert!(ops_core::allowed_command(cmd).is_err());
        }
    }

    #[test]
    fn reads_only_display_fields_and_all_visible_owners_per_socket() {
        let tcp = r#"  tcp   LISTEN  0  4096   *:8080    *:*    users:(("tide, worker",pid=42,fd=9),("网关",pid=3,fd=2),("网关",pid=3,fd=4))   "#;
        let rows = parse(&format!("{tcp}\n {UDP}   \n{TCP}\n{END}"), 0).unwrap();
        assert_eq!(json!(rows), json!([
            {"protocol":"tcp","address":"*","port":8080,"processes":[
                {"name":"网关","pid":3},{"name":"tide, worker","pid":42}]},
            {"protocol":"udp","address":"[::]","port":53,"processes":[]},
            {"protocol":"tcp","address":"0.0.0.0","port":22,"processes":[]}
        ]));
    }

    #[test]
    fn numeric_wildcard_scoped_and_ipv6_endpoints_are_preserved() {
        for local in ["127.0.0.53%lo", "[fe80::1]%eth0", "[fe80::2%ens3.7]",
                      "::1", "[::ffff:192.0.2.1]", "*", "192.0.2.1", "[::]"] {
            let row = parse_row(&format!("udp UNCONN 0 0 {local}:65535 *:*")).unwrap();
            assert_eq!(row.address, local);
            assert_eq!(row.port, 65535);
        }
        let same = parse(&format!("{TCP}\n{TCP}\n{END}"), 0).unwrap();
        assert_eq!(same.len(), 2); // distinct sockets can bind the same endpoint
    }

    #[test]
    fn only_a_complete_successful_response_can_mean_zero_listeners() {
        assert!(parse(END, 0).unwrap().is_empty());
        assert!(parse(END, 1).is_err());
        for s in ["", " ", "\n", END.trim_end(), &format!("\n{END}"), &format!("{END}{END}"),
                  &format!("{TCP}\n"), &format!("{TCP}{END}"), &format!("{END}warning\n")] {
            assert!(parse(s, 0).is_err());
        }
    }

    #[test]
    fn rejects_malformed_or_non_listening_rows_as_a_batch() {
        for s in ["", " ", "ss: warning", "Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port",
                  "tcp LISTEN 0 0 127.0.0.1:42", "tcp LISTEN 0 0 :80 *:*",
                  "tcp ESTAB 0 0 *:22 *:*", "udp LISTEN 0 0 *:22 *:*", "raw UNCONN 0 0 *:22 *:*",
                  "tcp LISTEN -1 0 *:22 *:*", "tcp LISTEN 0 4294967296 *:22 *:*",
                  "udp UNCONN 0 0 *:88 192.0.2.1:50", "tcp LISTEN 0 0 *:22 bad:*"] {
            reject(s);
        }
        for addr in ["*:0", "*:65536", "*:000001", "*:+80", "*:ssh", "example.invalid:80",
                     "127.0.0.999:80", "[::x]:80", "[::1:22", "[[::1]]:22", "[::1]%:22",
                     "[::1%a]%b:22", "fe80::1%1234567890123456:80", "[127.0.0.1]:9"] {
            reject(&format!("tcp LISTEN 0 8 {addr} *:*"));
        }
    }

    #[test]
    fn absent_owners_are_valid_but_partial_owners_fail() {
        for field in ["users:()", "users:", "extra", r#"users:(("",pid=1,fd=2))"#,
                      r#"users:(("a",pid=0,fd=2))"#, r#"users:(("a",pid=2147483648,fd=1))"#,
                      r#"users:(("a",pid=1,fd=-1))"#, r#"users:(("a",pid=1))"#,
                      r#"users:(("a",pid=1,fd=1),)"#, r#"users:(("a",pid=1,fd=1)) extra"#,
                      r#"users:(("a",pid=1,fd=1),("b",pid=2,fd=2)"#] {
            reject(&format!("{TCP} {field}"));
        }
    }

    #[test]
    fn rejects_invalid_utf8_controls_and_bidi_even_inside_an_owner() {
        assert!(read_output(&[0xff, 0x80][..]).is_err());
        for c in ['\0','\x1b','\t','\r','\n','\u{7f}','\u{85}','\u{061c}','\u{200f}',
                  '\u{2028}','\u{2029}','\u{202e}','\u{2067}'] {
            reject(&format!("{TCP} users:((\"a{c}b\",pid=1,fd=2))"));
            reject(&format!("{UDP}{c}"));
        }
    }

    #[test]
    fn enforces_byte_entry_and_line_limits_without_partial_output() {
        let max = MAX_OUTPUT as usize;
        let bytes = vec![b' '; max + 1];
        assert_eq!(read_output(&bytes[..max]).unwrap().len(), max);
        assert!(read_output(&bytes[..]).unwrap_err().contains("512 KiB"));
        assert!(parse(&" ".repeat(max + 1), 0).unwrap_err().contains("512 KiB"));
        let rows = format!("{TCP}\n").repeat(MAX_SOCKETS);
        assert_eq!(parse(&format!("{rows}{END}"), 0).unwrap().len(), MAX_SOCKETS);
        assert!(parse(&format!("{rows}{UDP}\n{END}"), 0).unwrap_err().contains("2048"));
        assert!(parse_row(&format!("{TCP:MAX_LINE$}")).is_some());
        assert!(parse_row(&format!("{TCP:MAX_LINE$} ")).is_none());
    }

    #[test]
    fn enforces_utf8_name_size_and_owner_count_before_deduplication() {
        let field = |name: &str| format!("(\"{name}\",pid=2,fd=3)");
        let row = |name: &str| format!("{UDP} users:({})", field(name));
        let name = "测".repeat(85);
        assert!(parse_row(&row(&name)).is_some());
        reject(&row(&(name + "a")));
        let entries = vec![field("demo"); MAX_OWNERS].join(",");
        assert!(parse_row(&format!("{TCP} users:({entries})")).is_some());
        reject(&format!("{TCP} users:({entries},{})", field("extra")));
    }

    #[test]
    fn nonzero_exits_return_static_chinese_errors_only() {
        for (code, expected) in [(127,"找不到 ss"), (126,"权限"), (124,"超时"), (255,"断开"), (1,"失败")] {
            let error = parse(&format!("hidden-name 192.0.2.11:9000\n{END}"), code).unwrap_err();
            assert!(error.contains(expected));
            assert!(!error.contains("hidden-name") && !error.contains("192.0.2.11") && !error.contains("9000"));
        }
    }
}

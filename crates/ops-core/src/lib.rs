//! Shared decisions and parsers. No UI, credentials, I/O or platform libraries.
pub mod status;
pub mod terminal;
pub mod mcp;
pub mod wsl;

pub type Result<T> = std::result::Result<T, String>;
pub const COMMANDS: &[&str] = &[
    "whoami", "hostname", "uname -a", "uptime", "df -h", "free -m", "pwd", "date", "id",
];

/// Return the static literal, never send the caller's string to the SSH channel.
pub fn allowed_command(request: &str) -> Result<&'static str> {
    COMMANDS.iter().copied().find(|&c| c == request)
        .ok_or_else(|| "命令不在只读白名单中".into())
}

pub fn check_access(enabled: bool, pinned: bool, uses_key: bool) -> Result<()> {
    if enabled && pinned && uses_key {
        Ok(())
    } else {
        Err("此连接未授权给 MCP，或缺少主机指纹/私钥".into())
    }
}

pub fn check_host(pin: Option<&str>, actual: &str) -> Result<()> {
    match pin {
        Some(expected) if !expected.is_empty() && expected == actual => Ok(()),
        Some(_) => Err("主机指纹已变更，已停止连接。请通过独立渠道核实密钥轮换，再到桌面端「主机指纹」重置".into()),
        None => Err("请先在桌面端核对主机指纹".into()),
    }
}

pub fn valid_text(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.len() <= max && !text.chars().any(char::is_control)
}

pub fn validate_host_port(host: &str, port: u16) -> Result<()> {
    if port == 0 || !valid_text(host, 253) ||
        !(host.parse::<std::net::Ipv6Addr>().is_ok() ||
          host.split('.').all(|label| !label.is_empty() && label.len() <= 63 &&
            !label.starts_with('-') && !label.ends_with('-') &&
            label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))) {
        return Err("请填写主机名或 IP 地址和有效端口 (1–65535)".into());
    }
    Ok(())
}

pub fn validate_profile(name: &str, host: &str, port: u16, user: &str, key: Option<&str>) -> Result<()> {
    validate_profile_fields(name, host, port, Some(user), key)
}

/// An imported draft can lack a login. Never infer one from the local account.
pub fn validate_profile_fields(name: &str, host: &str, port: u16, user: Option<&str>, key: Option<&str>) -> Result<()> {
    if !valid_text(name, 128) || user.is_some_and(|u| !valid_text(u, 128) || u.contains(char::is_whitespace)) {
        return Err("名称和用户名不能为空，用户名不能包含空格".into());
    }
    validate_host_port(host, port)?;
    if key.is_some_and(|v| !valid_text(v, 4096) || !std::path::Path::new(v).is_absolute()) {
        return Err("私钥必须使用绝对路径".into());
    }
    Ok(())
}

/// SFTP resolves relative paths against the remote home directory.
pub fn remote_path(path: &str) -> Result<&str> {
    if !valid_text(path, 4096) {
        return Err("无效的远程路径".into());
    }
    Ok(path)
}

/// Only append a single filename to the SFTP directory. Never interpret it as shell text.
pub fn upload_path(dir: &str, name: &str) -> Result<String> {
    remote_path(dir)?;
    if !valid_text(name, 255) || matches!(name, "." | "..") || name.contains(['/', '\\']) {
        return Err("文件名无效".into());
    }
    let result = format!("{}/{name}", dir.trim_end_matches('/'));
    remote_path(&result)?;
    Ok(result)
}

pub const MAX_OUTPUT: u64 = 256 * 1024;
pub const MAX_REQUEST: usize = 1024 * 1024;

pub fn limited_output(reader: impl std::io::Read) -> Result<String> {
    let bytes = limited_bytes(reader, MAX_OUTPUT)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Read at most one byte beyond the caller's fixed limit. Structured output
/// can then require valid UTF-8 without changing the generic command display.
pub fn limited_bytes(reader: impl std::io::Read, limit: u64) -> Result<Vec<u8>> {
    use std::io::Read;
    let mut bytes = Vec::new();
    reader.take(limit.saturating_add(1)).read_to_end(&mut bytes).map_err(|e| match e.kind() {
        std::io::ErrorKind::TimedOut => "读取命令结果超时，请稍后重试",
        _ => "读取命令结果失败，SSH 连接可能已断开",
    })?;
    if bytes.len() as u64 > limit {
        return Err(format!("输出超过 {} KiB 限制", limit / 1024));
    }
    Ok(bytes)
}

/// One JSON-RPC object per line. Drain oversized frames without buffering them.
pub fn read_frame(r: &mut impl std::io::BufRead) -> std::io::Result<Option<Result<Vec<u8>>>> {
    use std::io::{BufRead, Read};
    let mut bytes = Vec::new();
    if r.take(MAX_REQUEST as u64 + 1).read_until(b'\n', &mut bytes)? == 0 {
        return Ok(None);
    }
    if bytes.len() > MAX_REQUEST {
        if !bytes.ends_with(b"\n") {
            r.skip_until(b'\n')?;
        }
        return Ok(Some(Err("请求过长".into())));
    }
    Ok(Some(Ok(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn literal_only() {
        for cmd in COMMANDS { assert_eq!(allowed_command(cmd).unwrap(), *cmd); }
        for cmd in ["", "rm -rf /", "date;id", "id && whoami", "uname -a\n", "id|sh",
                    " id", "df -h /etc", "date > file", "$(id)", "ID", "id\0"] {
            assert!(allowed_command(cmd).is_err(), "{cmd}");
        }
    }
    #[test]
    fn all_access_conditions_required() {
        for n in 0..8 { assert_eq!(check_access(n & 1 != 0, n & 2 != 0, n & 4 != 0).is_ok(), n == 7); }
    }
    #[test]
    fn require_explicit_matching_pin() {
        assert!(check_host(None, "one").is_err());
        assert!(check_host(Some("one"), "two").is_err());
        assert!(check_host(Some(""), "").is_err());
        assert!(check_host(Some("one"), "one").is_ok());
    }
    #[test]
    fn host_and_identity() {
        for host in ["::1", "192.0.2.14", "db-2.example.com"] {
            validate_profile("主机", host, 22, "user", None).unwrap();
        }
        for host in ["ssh://example", "bad host", "user@host", "a:22", "host\nname", ""] {
            assert!(validate_profile("name", host, 22, "user", None).is_err());
        }
        assert!(validate_profile("n", "host", 0, "x", None).is_err());
        assert!(validate_profile("n", "host", 22, "", None).is_err());
        assert!(validate_profile_fields("n", "host", 22, None, None).is_ok());
        assert!(validate_profile_fields("n", "host", 22, Some(" "), None).is_err());
        assert!(validate_profile("n", "host", 22, "x", Some("key")).is_err());
        assert!(remote_path("/tmp/a\0b").is_err());
        assert_eq!(remote_path("a b"), Ok("a b"));
    }
    #[test]
    fn upload_uses_one_basename() {
        assert_eq!(upload_path("/", "a b.txt").unwrap(), "/a b.txt");
        assert_eq!(upload_path("/home/user/", "文件.txt").unwrap(), "/home/user/文件.txt");
        for name in ["", ".", "..", "../test", "x/y", "x\\y", "n\nx"] {
            assert!(upload_path("/tmp", name).is_err());
        }
    }
    #[test]
    fn limit_reads() {
        assert_eq!(limited_output(&b"OK"[..]).unwrap(), "OK");
        assert!(limited_output(std::io::repeat(0)).is_err());
    }
    #[test]
    fn remote_read_timeout_and_disconnect_are_distinct_and_redacted() {
        use std::io::{self, ErrorKind};
        struct Broken(ErrorKind);
        impl io::Read for Broken {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::new(self.0, "fixture error"))
            }
        }
        for (kind, expected) in [(ErrorKind::TimedOut, "超时"), (ErrorKind::ConnectionReset, "断开")] {
            let message = limited_output(Broken(kind)).unwrap_err();
            assert!(message.contains(expected) && !message.contains("fixture"));
        }
    }
    #[test]
    fn oversize_frame_does_not_consume_next() {
        let mut data = vec![b'a'; MAX_REQUEST+44];
        data.extend_from_slice(b"\n{}\n");
        let mut r = data.as_slice();
        assert!(read_frame(&mut r).unwrap().unwrap().is_err());
        assert_eq!(read_frame(&mut r).unwrap().unwrap().unwrap(), b"{}\n");
        assert!(read_frame(&mut r).unwrap().is_none());
    }
}

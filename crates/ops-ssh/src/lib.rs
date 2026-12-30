pub mod audit;
mod bridge;
mod containers;
mod filesystems;
mod forwards;
mod interfaces;
mod journal;
mod ports;
mod processes;
mod reachability;
mod services;
mod store;
pub mod transfer;
pub use containers::Container;
pub use filesystems::Filesystem;
pub use forwards::{ForwardState, ForwardStatus, Forwards};
pub use interfaces::NetworkInterface;
pub use journal::JournalEntry;
pub use ports::ListeningPort;
pub use processes::Process;
pub use reachability::{Reachability, ReachabilityError};
pub use services::Service;
pub use store::{metrics, settings, ssh_config, data_root, Auth, ConnectedProfile, FingerprintTarget, ForwardKind, ForwardRule, ImportSummary, Profile, Route, Snippet, SnippetDraft, Store};
pub use ops_core::{self, Result};
pub use zeroize::Zeroizing;
use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
use ops_core::{allowed_command, check_host, limited_output, remote_path, status};
use serde::Serialize;
use serde_json::{json, Value};
use ssh2::{Channel, ExtendedData, HashType, Session};
use std::{
    collections::HashMap,
    net::{TcpStream, ToSocketAddrs},
    path::Path,
    sync::{atomic::AtomicBool, mpsc::Receiver},
    time::Duration,
};

pub type Secret = Zeroizing<String>;

/// Integration point for a future system keychain. No password file fallback.
pub trait Keychain: Send + Sync {
    fn lookup(&self, id: &str) -> Result<Option<Secret>>;
}
pub struct NoKeychain;
impl Keychain for NoKeychain {
    fn lookup(&self, _: &str) -> Result<Option<Secret>> { Ok(None) }
}

pub struct Remote {
    session: Session,
    _bridges: bridge::Bridges,
    journal_units: journal::Units,
}

// Only static commands and the validated journal template can reach exec.
trait ChannelCommand {
    fn command(&self) -> &str;
}

impl ChannelCommand for &'static str {
    fn command(&self) -> &str { self }
}

// Keep diagnostics local even if the peer sent a detailed SSH error message.
fn command_error(error: ssh2::Error, fallback: &'static str) -> &'static str {
    use ssh2::ErrorCode::Session;
    match error.code() {
        Session(-9 | -30) => "SSH 命令通道超时，请稍后重试",
        Session(-7 | -13 | -26 | -43 | -45) => "SSH 连接已断开，请重新连接",
        Session(-22 | -32) => "服务器拒绝命令请求，请检查执行权限",
        _ => fallback,
    }
}

fn contains_text_controls(text: &str) -> bool {
    text.chars().any(|c| c.is_control() || matches!(c,
        '\u{2028}' | '\u{2029}' | '\u{061c}' | '\u{200e}' | '\u{200f}' |
        '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

impl Remote {
    fn handshake(profile: &Profile, via: Option<Session>, bridges: &bridge::Bridges,
                 cancel: Option<&forwards::Cancel>) -> Result<(Session, String)> {
        let mut session = Session::new().map_err(|_| "无法初始化 SSH")?;
        session.set_timeout(15_000);
        if let Some(parent) = via {
            bridges.attach(parent, &mut session, profile)?;
        } else {
            // Only the first peer is resolved locally. No direct fallback.
            let addresses = (profile.host.as_str(), profile.port).to_socket_addrs()
                .map_err(|_| "无法解析主机名")?;
            let socket = addresses.take(6)
                .take_while(|_| !cancel.is_some_and(|c| c.stopped()))
                .find_map(|a| TcpStream::connect_timeout(&a, Duration::from_secs(5)).ok())
                .ok_or("无法建立 TCP 连接，请检查地址、端口和网络")?;
            if let Some(c) = cancel { c.watch(&socket)?; }
            session.set_tcp_stream(socket);
        }
        session.handshake().map_err(|_| "SSH 握手失败或超时")?;
        let hash = session.host_key_hash(HashType::Sha256).ok_or("无法获取主机指纹")?;
        let fingerprint = format!("SHA256:{}", STANDARD_NO_PAD.encode(hash));
        Ok((session, fingerprint))
    }

    pub fn inspect(route: &Route) -> Result<String> {
        route.require_logins()?;
        if route.profiles().len() > 1 {
            route.require_pins()?;
            return Err("经跳板机连接仅使用已固定的指纹，不能单独探测目标".into());
        }
        let profile = route.target();
        let (_, actual) = Self::handshake(profile, None, &bridge::Bridges::default(), None)?;
        if profile.fingerprint.is_some() {
            check_host(profile.fingerprint.as_deref(), &actual)?;
        }
        Ok(actual)
    }

    pub fn connect(route: &Route, secrets: &HashMap<String, Secret>) -> Result<Self> {
        Self::connect_with_cancel(route, secrets, None)
    }

    fn connect_with_cancel(route: &Route, secrets: &HashMap<String, Secret>,
                           cancel: Option<&forwards::Cancel>) -> Result<Self> {
        let bridges = bridge::Bridges::default();
        let session = Self::establish(route, secrets,
            |profile, via| Self::handshake(profile, via, &bridges, cancel), Self::authenticate)?;
        Ok(Self { session, _bridges: bridges, journal_units: Default::default() })
    }

    fn establish<S>(
        route: &Route,
        secrets: &HashMap<String, Secret>,
        mut handshake: impl FnMut(&Profile, Option<S>) -> Result<(S, String)>,
        mut authenticate: impl FnMut(&S, &Profile, Option<&str>) -> Result<()>,
    ) -> Result<S> {
        // Check the entire snapshot before DNS, opening a socket or reading a key.
        route.require_pins()?;
        let mut via = None;
        for (i, profile) in route.profiles().iter().enumerate() {
            let label = route.label(i);
            let (session, actual) = handshake(profile, via).map_err(|e| {
                if i == 0 { format!("{label}：{e}") }
                else { format!("{} → {label}：{e}", route.label(i - 1)) }
            })?;
            // Verify the actual session before passing any credentials to it.
            check_host(profile.fingerprint.as_deref(), &actual).map_err(|e| format!("{label}：{e}"))?;
            let secret = secrets.get(&profile.id).map(|s| s.as_str());
            authenticate(&session, profile, secret).map_err(|e| format!("{label}：{e}"))?;
            via = Some(session);
        }
        via.ok_or_else(|| "连接路径为空".into())
    }

    fn authenticate(session: &Session, profile: &Profile, secret: Option<&str>) -> Result<()> {
        let auth = match profile.auth {
            Auth::Password => session.userauth_password(&profile.username, secret.ok_or("请输入密码")?),
            Auth::Key => session.userauth_pubkey_file(&profile.username, None,
                Path::new(profile.key_path.as_deref().ok_or("缺少私钥路径")?), secret),
        };
        if auth.is_err() || !session.authenticated() {
            return Err("SSH 认证失败，请检查用户名、密码或私钥及口令".into());
        }
        Ok(())
    }

    fn run(&self, command: &'static str) -> Result<(String, i32)> {
        self.run_with_reader(command, |channel| limited_output(channel))
    }

    fn run_with_reader(&self, command: impl ChannelCommand,
                       read: impl FnOnce(&mut Channel) -> Result<String>) -> Result<(String, i32)> {
        let mut channel = self.session.channel_session()
            .map_err(|e| command_error(e, "无法打开命令通道"))?;
        channel.handle_extended_data(ExtendedData::Merge)
            .map_err(|e| command_error(e, "无法设置命令通道"))?;
        channel.exec(command.command()).map_err(|e| command_error(e, "服务器拒绝执行命令，请检查权限"))?;
        let output = read(&mut channel)?;
        channel.wait_close().map_err(|e| command_error(e, "命令通道关闭失败"))?;
        let code = channel.exit_status().map_err(|e| command_error(e, "无法读取命令退出状态"))?;
        Ok((output, code))
    }

    pub fn exec(&self, command: &str) -> Result<Value> {
        let (output, code) = self.run(allowed_command(command)?)?;
        Ok(json!({"output": output, "exitCode": code}))
    }

    pub fn get_status(&self) -> Result<Value> {
        Ok(json!(self.sample_status()?))
    }

    pub fn sample_status(&self) -> Result<metrics::Snapshot> {
        let (output, code) = self.run(status::COLLECT)?;
        if code != 0 { return Err("状态采集失败，请检查 Linux /proc 和标准工具".into()); }
        Ok(status::parse(&output)?.into())
    }

    pub fn list_files(&self, path: &str) -> Result<Listing> {
        let sftp = self.session.sftp().map_err(|_| "无法启动 SFTP 子系统")?;
        let base = sftp.realpath(Path::new(remote_path(path)?)).map_err(|_| "远程目录不存在或无权访问")?;
        let mut dir = sftp.opendir(&base).map_err(|_| "无法打开远程目录")?;
        let mut files = Vec::new();
        let mut truncated = false;
        loop {
            let (name, stat) = match dir.readdir() {
                Ok(pair) => pair,
                Err(e) if e.code() == ssh2::ErrorCode::Session(-16) => break, // LIBSSH2_ERROR_FILE
                Err(_) => return Err("读取远程目录失败".into()),
            };
            let Some(name) = name.to_str() else { continue };
            if name == "." || name == ".." || name.contains(['/', '\\']) || remote_path(name).is_err() { continue; }
            if files.len() == 1000 { truncated = true; break; }
            files.push(Entry {
                name: name.into(), size: stat.size.unwrap_or_default(), modified: stat.mtime,
                kind: if stat.is_dir() { "dir" } else if stat.is_file() { "file" } else { "other" },
            });
        }
        files.sort_by(|a,b| (a.kind != "dir", &a.name).cmp(&(b.kind != "dir", &b.name)));
        Ok(Listing { path: base.to_str().ok_or("需要 UTF-8 路径")?.into(), files, truncated })
    }

}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    size: u64,
    modified: Option<u64>,
    kind: &'static str,
}
#[derive(Serialize)]
pub struct Listing {
    path: String,
    files: Vec<Entry>,
    truncated: bool,
}

pub use ops_core::terminal::Input;

/// Own a dedicated SSH connection for the PTY. The ssh2 blocking mode is
/// session-wide, so status and SFTP use a separate authenticated connection.
pub struct Shell {
    remote: Remote,
    channel: Channel,
}

impl Remote {
    pub fn shell(self, cols: u32, rows: u32) -> Result<Shell> {
        let mut channel = self.session.channel_session().map_err(|_| "无法创建终端通道")?;
        channel.request_pty("xterm-256color", None, Some((cols, rows, 0, 0)))
            .map_err(|_| "远程主机不支持 PTY")?;
        channel.shell().map_err(|_| "无法启动交互式 shell")?;
        self.session.set_blocking(false);
        Ok(Shell { remote:self, channel })
    }
}

impl Shell {
    pub fn pump(
        mut self,
        rx: Receiver<Input>,
        cancelled: &AtomicBool,
        output: impl FnMut(&[u8]) -> Result<()>,
    ) -> Result<()> {
        let result = ops_core::terminal::pump(
            &mut self.channel, rx, cancelled,
            |channel, c, r| match channel.request_pty_size(c, r, None, None) {
                Ok(()) => Ok(true),
                Err(e) if e.code() == ssh2::ErrorCode::Session(-37) => Ok(false), // EAGAIN
                Err(_) => Err("无法调整终端尺寸".into()),
            },
            output,
        );
        self.remote.session.set_timeout(1500);
        self.remote.session.set_blocking(true);
        let _ = self.channel.close();
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_channel_failures_do_not_expose_server_messages() {
        for (code, expected) in [(-9, "超时"), (-30, "超时"), (-13, "断开"),
                                (-43, "断开"), (-22, "权限"), (-1, "通道异常")] {
            let error = ssh2::Error::new(ssh2::ErrorCode::Session(code), "fixture-only");
            let message = command_error(error, "通道异常");
            assert!(message.contains(expected) && !message.contains("fixture"));
        }
    }

    fn mock_route() -> Route {
        let root = tempfile::tempdir().unwrap();
        let db = Store(root.path().into());
        let mut parent = None;
        let mut rows = Vec::new();
        for (i, id) in ["one", "two", "end"].iter().enumerate() {
            rows.push(json!({
                "id":id, "name":id, "host":format!("{id}.invalid"), "port":22, "username":"fake",
                "auth":if i == 1 { "key" } else { "password" },
                "keyPath":if i == 1 { Some(root.path().join("unused")) } else { None },
                "fingerprint":format!("SHA256:{}", STANDARD_NO_PAD.encode([i as u8; 32])),
                "jumpProfileId":parent,
            }));
            parent = Some(id);
        }
        std::fs::write(db.file(), serde_json::to_vec(&rows).unwrap()).unwrap();
        db.route("end").unwrap()
    }

    #[test]
    fn each_handshake_uses_the_previous_session_and_its_own_login() {
        let route = mock_route();
        let secrets = HashMap::from([
            ("one".to_owned(), Secret::new("fake-first".to_owned())),
            ("end".to_owned(), Secret::new("fake-last".to_owned())),
        ]);
        let mut logins = Vec::new();
        let target = Remote::establish(&route, &secrets, |p, via| {
            assert_eq!(via, p.jump_profile_id);
            Ok((p.id.clone(), p.fingerprint.clone().unwrap()))
        }, |session, p, secret| {
            assert_eq!(session, &p.id);
            match p.id.as_str() {
                "one" => assert_eq!((p.auth, secret), (Auth::Password, Some("fake-first"))),
                "two" => assert_eq!((p.auth, secret), (Auth::Key, None)),
                "end" => assert_eq!((p.auth, secret), (Auth::Password, Some("fake-last"))),
                _ => unreachable!(),
            }
            logins.push(p.id.clone());
            Ok(())
        }).unwrap();
        assert_eq!(logins, ["one", "two", "end"]);
        assert_eq!(target, "end");
    }

    #[test]
    fn mismatched_host_key_stops_before_authentication_at_any_hop() {
        let route = mock_route();
        for (bad, hop) in route.profiles().iter().enumerate() {
            let mut handshakes = 0;
            let mut logins = 0;
            let error = Remote::establish(&route, &HashMap::new(), |p, _| {
                handshakes += 1;
                let actual = if p == hop { format!("SHA256:{}", STANDARD_NO_PAD.encode([9; 32])) }
                    else { p.fingerprint.clone().unwrap() };
                Ok(((), actual))
            }, |_, _, _| { logins += 1; Ok(()) }).unwrap_err();
            assert_eq!(handshakes, bad + 1);
            assert_eq!(logins, bad);
            assert!(error.contains(&route.label(bad)) && error.contains("指纹已变更"));
        }
    }

    #[test]
    fn forwarding_and_login_errors_identify_the_failed_segment() {
        let route = mock_route();
        let error = Remote::establish(&route, &HashMap::new(), |p, _| {
            if p.id == "end" { return Err("direct-tcpip".into()); }
            Ok(((), p.fingerprint.clone().unwrap()))
        }, |_, _, _| Ok(())).unwrap_err();
        assert!(error.contains("two") && error.contains("目标主机") && error.contains("direct-tcpip"));
        let error = Remote::establish(&route, &HashMap::new(),
            |p, _| Ok(((), p.fingerprint.clone().unwrap())),
            |_, p, _| if p.id == "two" { Err("认证失败".into()) } else { Ok(()) },
        ).unwrap_err();
        assert!(error.contains("第 2 跳") && error.contains("认证失败"));
        assert!(!error.contains("目标主机"));
    }
}

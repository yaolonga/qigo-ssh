//! -R accepts forwarded-tcpip channels from the final SSH session. The server
//! never supplies the destination of the corresponding local TCP connection.
use super::{relay::{retry, Channel, Relay, MAX_NEGOTIATING, OPEN_TIMEOUT}, Cancel, ForwardState};
use crate::{ForwardRule, Result};
use std::{
    io::{self, ErrorKind},
    net::{SocketAddr, TcpStream},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const TARGET_ERROR: &str = "上次接入无法连接本机目标，请检查回环地址、端口和服务状态";

pub(super) trait Listener {
    type Stream: Channel;
    fn accept(&mut self) -> io::Result<Self::Stream>;
}

impl Listener for ssh2::Listener {
    type Stream = ssh2::Channel;
    fn accept(&mut self) -> io::Result<Self::Stream> {
        ssh2::Listener::accept(self).map_err(Into::into)
    }
}

struct Connecting<C> {
    socket: TcpStream,
    channel: C,
    since: Instant,
}

impl<C> Connecting<C> {
    // Poll alongside the SSH channels. A slow local connect must not block
    // other clients or prevent cancellation.
    fn connected(&self, target: SocketAddr) -> io::Result<bool> {
        if self.since.elapsed() >= CONNECT_TIMEOUT { return Err(ErrorKind::TimedOut.into()); }
        if let Some(error) = self.socket.take_error()? { return Err(error); }
        match self.socket.peer_addr() {
            Ok(peer) if peer == target && self.socket.local_addr()? != peer => Ok(true),
            Ok(_) => Err(ErrorKind::InvalidData.into()),
            Err(e) if e.kind() == ErrorKind::NotConnected || retry(&e) => Ok(false),
            Err(e) => Err(e),
        }
    }
}

pub(super) fn serve<L: Listener>(
    rule: &ForwardRule, cancel: &Cancel, state: &Mutex<ForwardState>,
    mut listen: impl FnMut(SocketAddr) -> io::Result<(L, u16)>,
) -> Result<()> {
    let target = rule.local_addr()?;
    let addr = rule.remote_listener()?;
    let since = Instant::now();
    let mut listener = loop {
        if cancel.stopped() { return Ok(()); }
        if since.elapsed() >= OPEN_TIMEOUT {
            return Err(format!("请求服务器监听 {addr} 超时，请检查 SSH 连接"));
        }
        match listen(addr) {
            Ok((listener, port)) if port == addr.port() => break listener,
            Ok(_) => return Err("服务器返回的监听端口与请求不符，已取消远程转发".into()),
            Err(e) if retry(&e) => thread::sleep(Duration::from_millis(4)),
            Err(_) => return Err(format!(
                "服务器拒绝或无法监听 {addr}，请检查端口占用、监听权限及 SSH 远程转发策略"
            )),
        }
    };
    let mut relay = Relay::start(rule, cancel, state, addr)?;
    let mut pending = Vec::new();
    while !cancel.stopped() {
        let mut moved = false;
        if pending.len() < MAX_NEGOTIATING {
            match listener.accept() {
                Ok(channel) => {
                    if cancel.stopped() { break; }
                    match mio::net::TcpStream::connect(target) {
                        Ok(socket) => pending.push(Connecting {
                            socket: socket.into(), channel, since: Instant::now(),
                        }),
                        Err(_) => {
                            relay.closing.push(channel);
                            relay.last_error = Some(TARGET_ERROR);
                        }
                    }
                    moved = true;
                }
                Err(e) if retry(&e) => {}
                Err(_) => return Err("服务器远程监听中断，请检查 SSH 连接并重新启动转发".into()),
            }
        }
        for i in (0..pending.len()).rev() {
            let result = pending[i].connected(target);
            if matches!(result, Ok(false)) { continue; }
            let entry = pending.swap_remove(i);
            if result.is_ok() {
                relay.add(entry.socket, entry.channel);
                relay.last_error = None;
            } else {
                relay.closing.push(entry.channel);
                relay.last_error = Some(TARGET_ERROR);
            }
        }
        relay.step(cancel, moved, !pending.is_empty())?;
    }
    // ssh2::Listener::drop sends cancel-tcpip-forward. The caller closes the
    // dedicated transport after this function releases every channel/socket.
    drop(listener);
    Ok(())
}

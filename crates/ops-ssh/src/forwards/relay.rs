use super::{socks::{Handshake, Reply, Request}, Cancel, ForwardState};
use crate::{bridge::{progress, Pending}, ForwardRule, Result};
use std::{
    collections::VecDeque,
    io::{self, ErrorKind, Read, Write},
    net::{Shutdown, SocketAddr, TcpListener, TcpStream},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

pub(super) const OPEN_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const MAX_NEGOTIATING: usize = 64;

struct Opening {
    socket: TcpStream,
    peer: SocketAddr,
    host: String,
    port: u16,
    queued: Instant,
    started: Option<Instant>,
}

impl Opening {
    fn attempt<C>(&mut self, open: &mut impl FnMut(SocketAddr, &str, u16) -> io::Result<C>)
        -> io::Result<C>
    {
        // A queued CONNECT may expire without touching libssh2. Once a channel
        // open starts it needs its own full timeout and the same retry arguments.
        if self.started.is_none() && self.queued.elapsed() >= OPEN_TIMEOUT {
            return Err(ErrorKind::TimedOut.into());
        }
        self.started.get_or_insert_with(Instant::now);
        open(self.peer, &self.host, self.port)
    }
}

struct Response<C> {
    socket: TcpStream,
    reply: Reply,
    channel: Option<C>,
    since: Instant,
}

impl<C> Response<C> {
    fn new(socket: TcpStream, reply: Reply, channel: Option<C>) -> Self {
        Self { socket, reply, channel, since: Instant::now() }
    }
}

pub(super) fn retry(e: &io::Error) -> bool {
    matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted)
}

pub(super) trait Channel: Read + Write {
    fn send_eof(&mut self) -> io::Result<()>;
    fn close(&mut self) -> io::Result<()>;
}

impl Channel for ssh2::Channel {
    fn send_eof(&mut self) -> io::Result<()> { ssh2::Channel::send_eof(self).map_err(Into::into) }
    fn close(&mut self) -> io::Result<()> { ssh2::Channel::close(self).map_err(Into::into) }
}

struct Client<C> {
    socket: TcpStream,
    channel: C,
    outbound: Pending,
    inbound: Pending,
    sent_eof: bool,
    received_eof: bool,
}

impl<C: Channel> Client<C> {
    fn new(socket: TcpStream, channel: C) -> Box<Self> {
        Box::new(Self {
            socket, channel, outbound: Pending::new(), inbound: Pending::new(),
            sent_eof: false, received_eof: false,
        })
    }

    // A TCP FIN closes just one direction. Drain all pending bytes before
    // forwarding it, and continue relaying the response on the other half.
    fn step(&mut self) -> io::Result<bool> {
        let mut moved = false;
        if !self.sent_eof {
            match progress(self.outbound.step(&mut self.socket, &mut self.channel)) {
                Err(e) if e.kind() == ErrorKind::UnexpectedEof => {
                    self.sent_eof = progress(self.channel.send_eof().map(|_| true))?;
                }
                other => moved |= other?,
            }
        }
        if !self.received_eof {
            match progress(self.inbound.step(&mut self.channel, &mut self.socket)) {
                Err(e) if e.kind() == ErrorKind::UnexpectedEof => {
                    self.socket.shutdown(Shutdown::Write)?;
                    self.received_eof = true;
                }
                other => moved |= other?,
            }
        }
        Ok(moved)
    }
}

// Once both ends are connected the relay is identical for -L, -D and -R.
// Keep the same pending buffers even as other clients are added or removed.
pub(super) struct Relay<'a, C> {
    state: &'a Mutex<ForwardState>,
    listen_addr: SocketAddr,
    published: (usize, Option<&'static str>),
    clients: Vec<Box<Client<C>>>,
    pub(super) closing: Vec<C>,
    pub(super) last_error: Option<&'static str>,
    last_check: Instant,
}

impl<'a, C: Channel> Relay<'a, C> {
    pub(super) fn start(rule: &ForwardRule, cancel: &Cancel, state: &'a Mutex<ForwardState>,
                        listen_addr: SocketAddr) -> Result<Self> {
        {
            let mut current = state.lock().unwrap();
            if cancel.stopped() { return Err("已取消转发".into()); }
            *current = ForwardState::Running { listen_addr, active_connections: 0, last_error: None };
        }
        cancel.record(super::Action::Start(rule), true);
        Ok(Self {
            state, listen_addr, published: (0, None), clients: Vec::new(),
            closing: Vec::new(), last_error: None, last_check: Instant::now(),
        })
    }

    pub(super) fn add(&mut self, socket: TcpStream, channel: C) {
        self.clients.push(Client::new(socket, channel));
    }

    pub(super) fn step(&mut self, cancel: &Cancel, mut moved: bool, negotiating: bool) -> Result<()> {
        if self.last_check.elapsed() >= Duration::from_secs(1) {
            if cancel.transport_closed() { return Err("SSH 连接已断开，请重新启动转发".into()); }
            self.last_check = Instant::now();
        }
        for i in (0..self.clients.len()).rev() {
            let client = &mut self.clients[i];
            let result = client.step();
            if result.is_err() || (client.sent_eof && client.received_eof) {
                self.closing.push(self.clients.swap_remove(i).channel);
            }
            moved |= result.unwrap_or(false);
        }
        self.closing.retain_mut(|c| matches!(c.close(), Err(e) if retry(&e)));
        let count = self.clients.len();
        if self.published != (count, self.last_error) {
            self.published = (count, self.last_error);
            *self.state.lock().unwrap() = ForwardState::Running {
                listen_addr: self.listen_addr, active_connections: count, last_error: self.last_error,
            };
        }
        if !moved {
            let idle = count == 0 && self.closing.is_empty() && !negotiating;
            thread::sleep(Duration::from_millis(if idle { 20 } else { 4 }));
        }
        Ok(())
    }
}

// libssh2 keeps a single in-progress channel-open request per session. Retry
// that same request on EAGAIN while continuing to pump established channels.
pub(super) fn serve<C: Channel>(
    rule: &ForwardRule, cancel: &Cancel, state: &Mutex<ForwardState>,
    mut open: impl FnMut(SocketAddr, &str, u16) -> io::Result<C>,
) -> Result<()> {
    if cancel.stopped() { return Ok(()); }
    let fixed = rule.destination()?;
    let addr = rule.local_addr()?;
    let listener = TcpListener::bind(addr).map_err(|e| match e.kind() {
        ErrorKind::AddrInUse => format!("本地端口已被占用：{addr}，请更换端口"),
        ErrorKind::PermissionDenied => format!("没有权限监听 {addr}，请更换端口"),
        _ => format!("无法监听 {addr}，请检查本机回环网络"),
    })?;
    listener.set_nonblocking(true).map_err(|_| "无法设置非阻塞监听")?;
    let listen_addr = listener.local_addr().map_err(|_| "无法获取本地监听地址")?;
    let mut handshakes = Vec::new();
    let mut opening = VecDeque::new();
    let mut responses = Vec::new();
    let mut relay = Relay::start(rule, cancel, state, listen_addr)?;
    while !cancel.stopped() {
        let mut moved = false;
        let accept = if fixed.is_some() { opening.is_empty() } else {
            handshakes.len() + opening.len() + responses.len() < MAX_NEGOTIATING
        };
        if accept {
            match listener.accept() {
                Ok((socket, peer)) => {
                    socket.set_nonblocking(true).map_err(|_| "无法设置本地接入连接")?;
                    let since = Instant::now();
                    if let Some((host, port)) = fixed {
                        opening.push_back(Opening { socket, peer, host: host.into(), port, queued: since, started: None });
                    } else {
                        handshakes.push((socket, peer, Handshake::new(since)));
                    }
                    moved = true;
                }
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted |
                    ErrorKind::ConnectionAborted) => {}
                Err(_) => return Err("本地监听中断，请重新启动转发".into()),
            }
        }
        let now = Instant::now();
        for i in (0..handshakes.len()).rev() {
            let (socket, _, handshake) = &mut handshakes[i];
            let result = handshake.poll(socket, now);
            if matches!(&result, Err(e) if retry(e)) { continue; }
            let (socket, peer, _) = handshakes.swap_remove(i);
            match result {
                Ok(Request::Connect(host, port)) => {
                    opening.push_back(Opening { socket, peer, host, port, queued: now, started: None });
                }
                Ok(Request::Reject(reply)) => responses.push(Response::new(socket, reply, None)),
                Err(_) => {} // Partial, malformed or expired handshake. Drop just this socket.
            }
        }
        if let Some(mut request) = opening.pop_front() {
            match request.attempt(&mut open) {
                Ok(channel) => {
                    relay.last_error = None;
                    if fixed.is_some() {
                        relay.add(request.socket, channel);
                    } else {
                        responses.push(Response::new(request.socket, Reply::connect(0), Some(channel)));
                    }
                    moved = true;
                }
                Err(e) if retry(&e) => {
                    if request.started.is_some_and(|start| start.elapsed() >= OPEN_TIMEOUT) {
                        // An unfinished libssh2 request cannot be reused for a different destination.
                        if fixed.is_none() { let _ = Reply::connect(1).send(&mut request.socket); }
                        return Err("打开 direct-tcpip 通道超时".into());
                    }
                    opening.push_front(request);
                }
                Err(e) => {
                    let kind = e.kind();
                    if fixed.is_none() {
                        responses.push(Response::new(request.socket, Reply::failure(kind), None));
                    } else if !matches!(kind, ErrorKind::PermissionDenied | ErrorKind::ConnectionRefused) {
                        return Err("无法打开 direct-tcpip 通道，请检查 SSH 连接".into());
                    }
                    relay.last_error = Some(if kind == ErrorKind::TimedOut {
                        "上次接入等待通道超时，请重试"
                    } else {
                        "上次接入失败，SSH 主机拒绝或无法打开 direct-tcpip 通道，请检查转发权限及目标地址和端口"
                    });
                }
            }
        }
        // Neither client data nor an upstream banner may precede SOCKS success.
        for i in (0..responses.len()).rev() {
            let response = &mut responses[i];
            let sent = response.reply.send(&mut response.socket);
            if matches!(&sent, Err(e) if retry(e)) && response.since.elapsed() < Duration::from_secs(5) {
                continue;
            }
            let response = responses.swap_remove(i);
            if let Some(channel) = response.channel {
                if sent.is_ok() { relay.add(response.socket, channel); }
                else { relay.closing.push(channel); }
            }
        }
        relay.step(cancel, moved, !opening.is_empty() || !handshakes.is_empty() || !responses.is_empty())?;
    }
    Ok(())
}

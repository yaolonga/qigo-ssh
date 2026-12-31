//! libssh2 handshakes require an OS socket, while a direct-tcpip channel
//! implements Read + Write. Give each inner session one end of a private pair.
//! A single nonblocking worker owns the channel (and thus the parent session).
use crate::{Profile, Result};
use ssh2::Session;
use std::{
    io::{self, ErrorKind, Read, Write},
    sync::{atomic::{AtomicBool, Ordering}, Arc},
    thread,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

const RETRY_DELAY: Duration = Duration::from_millis(4);
const DRAIN_TIMEOUT: Duration = Duration::from_secs(1);
const BUFFER_SIZE: usize = 16 * 1024;

#[cfg(unix)]
fn socket_pair() -> io::Result<(std::os::unix::net::UnixStream, std::os::unix::net::UnixStream)> {
    std::os::unix::net::UnixStream::pair()
}

#[cfg(windows)]
fn socket_pair() -> io::Result<(std::net::TcpStream, std::net::TcpStream)> {
    use std::net::{TcpListener, TcpStream};
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let client = TcpStream::connect(listener.local_addr()?)?;
    let (peer, addr) = listener.accept()?;
    if addr != client.local_addr()? {
        return Err(ErrorKind::PermissionDenied.into());
    }
    client.set_nodelay(true)?;
    peer.set_nodelay(true)?;
    Ok((client, peer))
}

#[derive(Default)]
pub(super) struct Bridges {
    stop: Arc<AtomicBool>,
}

impl Drop for Bridges {
    fn drop(&mut self) {
        // Also stop a worker stalled with a full write buffer on both sides.
        self.stop.store(true, Ordering::Relaxed);
    }
}

pub(super) fn open_channel<C>(
    dest: &Profile,
    open: impl FnOnce(&str, u16) -> std::result::Result<C, ssh2::Error>,
) -> Result<C> {
    // Bound work before the shared text validator scans leading/trailing whitespace.
    // Never trim or truncate a destination, or forward diagnostics from either layer.
    const MAX_HOST_BYTES: usize = 253;
    if dest.host.len() > MAX_HOST_BYTES ||
        ops_core::validate_host_port(&dest.host, dest.port).is_err()
    {
        return Err("请填写主机名或 IP 地址和有效端口 (1–65535)".into());
    }
    open(&dest.host, dest.port)
        .map_err(|_| "无法打开 direct-tcpip 通道，请检查跳板机转发权限和下一跳地址".into())
}

impl Bridges {
    pub fn attach(&self, parent: Session, next: &mut Session, dest: &Profile) -> Result<()> {
        let mut channel = open_channel(dest, |host, port| parent.channel_direct_tcpip(host, port, None))?;
        let (socket, mut peer) = socket_pair().map_err(|_| "无法创建本地转发通道")?;
        peer.set_nonblocking(true).map_err(|_| "无法设置本地转发通道")?;
        parent.set_blocking(false);
        let stop = self.stop.clone();
        thread::Builder::new().name("ssh-direct-tcpip".into()).spawn(move || {
            let _ = relay(&mut peer, &mut channel, &stop);
            // Propagate EOF to the inner SSH session before cleaning up the parent.
            drop(peer);
            parent.set_timeout(1000);
            parent.set_blocking(true);
            let _ = channel.close();
        }).map_err(|_| "无法启动跳板机转发线程")?;
        next.set_tcp_stream(socket);
        Ok(())
    }
}

pub(super) struct Pending {
    // Wipe any unsent suffix on drop, including cancellation and fatal errors.
    bytes: Zeroizing<[u8; BUFFER_SIZE]>,
    start: usize,
    end: usize,
}

impl Pending {
    pub(super) fn new() -> Self {
        Self { bytes: Zeroizing::new([0; BUFFER_SIZE]), start: 0, end: 0 }
    }

    // Port forwarding uses UnexpectedEof to drive its own half-close handling.
    pub(super) fn step(&mut self, from: &mut impl Read, to: &mut impl Write) -> io::Result<bool> {
        self.transfer(from, to, || false)?.ok_or_else(|| ErrorKind::UnexpectedEof.into())
    }

    fn read_block(&mut self, from: &mut impl Read) -> io::Result<usize> {
        let count = match from.read(&mut self.bytes[..]) {
            Ok(n) if n <= BUFFER_SIZE => Ok(n),
            Ok(_) => Err(ErrorKind::InvalidData),
            Err(e) => Err(e.kind()),
        };
        // A reader can touch bytes beyond its reported prefix, even on EAGAIN.
        // Errors have no valid prefix. Avoid rewriting 16 KiB on every idle poll.
        static ZEROES: [u8; BUFFER_SIZE] = [0; BUFFER_SIZE];
        let scratch = &mut self.bytes[count.unwrap_or(0)..];
        if scratch != &ZEROES[..scratch.len()] {
            scratch.fill(0);
        }
        count.map_err(Into::into)
    }

    // Only a clean zero read returns None. An explicit UnexpectedEof from
    // either adapter is a failure and must not trigger further I/O.
    fn transfer(
        &mut self,
        from: &mut impl Read,
        to: &mut impl Write,
        stopped: impl FnOnce() -> bool,
    ) -> io::Result<Option<bool>> {
        // Peer errors can contain arbitrary text. Only the kind is used for control flow.
        // Check counts before changing offsets, even for a misbehaving Read or Write.
        if self.start == self.end {
            let n = self.read_block(from)?;
            if n == 0 { return Ok(None); }
            // The owner may have dropped during read. Do not start a new write
            // or signal a clean EOF that would drain the opposite direction.
            if stopped() { return Ok(Some(false)); }
            self.start = 0;
            self.end = n;
        }
        self.write_pending(to).map(Some)
    }

    // Keep the exact remaining slice across short writes and libssh2 EAGAIN.
    fn write_pending(&mut self, to: &mut impl Write) -> io::Result<bool> {
        let remaining = &mut self.bytes[self.start..self.end];
        let n = to.write(remaining).map_err(|e| e.kind())?;
        if n > remaining.len() { return Err(ErrorKind::InvalidData.into()); }
        // A later Read can inspect the buffer. Erase only acknowledged bytes,
        // keeping the exact suffix for retries without clearing idle buffers.
        remaining[..n].fill(0);
        self.start += n;
        // libssh2 can report zero when waiting for a channel window adjustment.
        Ok(n > 0)
    }

    // The opposite reader reached EOF. Finish only bytes already accepted,
    // without allowing an unwritable peer to hold the worker indefinitely.
    fn finish(&mut self, to: &mut impl Write, stop: &AtomicBool) -> io::Result<()> {
        let started = Instant::now();
        while !stop.load(Ordering::Relaxed) {
            if self.start == self.end { return Err(ErrorKind::UnexpectedEof.into()); }
            if started.elapsed() >= DRAIN_TIMEOUT { return Err(ErrorKind::TimedOut.into()); }
            if !progress(self.write_pending(to))? && !stop.load(Ordering::Relaxed) {
                thread::sleep(RETRY_DELAY);
            }
        }
        Ok(())
    }
}

pub(super) fn progress(result: io::Result<bool>) -> io::Result<bool> {
    match result {
        Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => Ok(false),
        // Forwarding also passes channel control errors (send_eof) here directly.
        Err(e) => Err(e.kind().into()),
        ok => ok,
    }
}

pub(super) fn relay(
    socket: &mut (impl Read + Write),
    channel: &mut (impl Read + Write),
    stop: &AtomicBool,
) -> io::Result<()> {
    let (mut outbound, mut inbound) = (Pending::new(), Pending::new());
    let stopped = || stop.load(Ordering::Relaxed);
    while !stopped() {
        let Some(sent) = outbound.transfer(socket, channel, stopped).transpose() else {
            return inbound.finish(socket, stop);
        };
        let sent = progress(sent)?;
        if stopped() { break; }
        let Some(received) = inbound.transfer(channel, socket, stopped).transpose() else {
            return outbound.finish(channel, stop);
        };
        let received = progress(received)?;
        if !sent && !received && !stopped() { thread::sleep(RETRY_DELAY); }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_writes_and_backpressure_retry_the_exact_pending_bytes() {
        #[derive(Default)]
        struct Sink {
            calls: usize,
            received: Vec<u8>,
        }
        impl Write for Sink {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                self.calls += 1;
                match self.calls {
                    1 => { self.received.extend(&bytes[..2]); Ok(2) }
                    2 => Err(ErrorKind::WouldBlock.into()),
                    3 => Ok(0),
                    4 => Err(ErrorKind::Interrupted.into()),
                    _ => { self.received.extend(bytes); Ok(bytes.len()) }
                }
            }
            fn flush(&mut self) -> io::Result<()> { unreachable!() }
        }
        let mut src = &b"abcdef"[..];
        let mut sink = Sink::default();
        let mut pending = Pending::new();
        for expected in [true, false, false, false, true] {
            assert_eq!(progress(pending.step(&mut src, &mut sink)).unwrap(), expected);
        }
        assert_eq!(sink.received, b"abcdef");
        assert_eq!(pending.step(&mut src, &mut sink).unwrap_err().kind(), ErrorKind::UnexpectedEof);
    }

    #[cfg(unix)]
    #[test]
    fn local_pairs_relay_both_directions_and_stop_when_owner_drops() {
        let (mut client, mut left) = socket_pair().unwrap();
        let (mut right, mut upstream) = socket_pair().unwrap();
        left.set_nonblocking(true).unwrap();
        right.set_nonblocking(true).unwrap();
        for end in [&client, &upstream] {
            end.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            end.set_write_timeout(Some(Duration::from_secs(3))).unwrap();
        }
        let owner = Bridges::default();
        let stop = owner.stop.clone();
        let worker = thread::spawn(move || relay(&mut left, &mut right, &stop));
        let a = vec![0x55; 32 * 1024 + 1];
        let b = vec![0xaa; a.len()];
        client.write_all(&a).unwrap();
        upstream.write_all(&b).unwrap();
        let mut result = vec![0; a.len()];
        client.read_exact(&mut result).unwrap();
        assert_eq!(result, b);
        upstream.read_exact(&mut result).unwrap();
        assert_eq!(result, a);
        drop(owner);
        assert_eq!(client.read(&mut result).unwrap(), 0);
        worker.join().unwrap().unwrap();
    }
}

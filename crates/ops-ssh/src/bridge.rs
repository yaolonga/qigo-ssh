//! libssh2 handshakes require an OS socket, while a direct-tcpip channel
//! implements Read + Write. Give each inner session one end of a private pair.
//! A single nonblocking worker owns the channel (and thus the parent session).
use crate::{Profile, Result};
use ssh2::Session;
use std::{
    io::{self, ErrorKind, Read, Write},
    sync::{atomic::{AtomicBool, Ordering}, Arc},
    thread,
    time::Duration,
};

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

impl Bridges {
    pub fn attach(&self, parent: Session, next: &mut Session, dest: &Profile) -> Result<()> {
        let mut channel = parent.channel_direct_tcpip(&dest.host, dest.port, None)
            .map_err(|_| "无法打开 direct-tcpip 通道，请检查跳板机转发权限和下一跳地址")?;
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
    bytes: [u8; 16 * 1024],
    start: usize,
    end: usize,
}

impl Pending {
    pub(super) fn new() -> Self { Self { bytes: [0; 16 * 1024], start: 0, end: 0 } }

    // Keep the exact remaining slice across short writes and libssh2 EAGAIN.
    pub(super) fn step(&mut self, from: &mut impl Read, to: &mut impl Write) -> io::Result<bool> {
        if self.start == self.end {
            self.end = from.read(&mut self.bytes)?;
            self.start = 0;
            if self.end == 0 { return Err(ErrorKind::UnexpectedEof.into()); }
        }
        let n = to.write(&self.bytes[self.start..self.end])?;
        self.start += n;
        // libssh2 can report zero when waiting for a channel window adjustment.
        Ok(n > 0)
    }
}

pub(super) fn progress(result: io::Result<bool>) -> io::Result<bool> {
    match result {
        Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => Ok(false),
        other => other,
    }
}

fn relay(
    socket: &mut (impl Read + Write),
    channel: &mut (impl Read + Write),
    stop: &AtomicBool,
) -> io::Result<()> {
    let (mut outbound, mut inbound) = (Pending::new(), Pending::new());
    while !stop.load(Ordering::Relaxed) {
        let sent = progress(outbound.step(socket, channel))?;
        let received = progress(inbound.step(channel, socket))?;
        if !sent && !received { thread::sleep(Duration::from_millis(4)); }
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

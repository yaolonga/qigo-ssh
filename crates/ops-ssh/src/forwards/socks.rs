//! RFC 1928, no authentication and CONNECT only. Never resolve a destination
//! here: the SSH server receives the host string in direct-tcpip.
use std::{
    io::{self, ErrorKind, Read, Write},
    net::{Ipv4Addr, Ipv6Addr},
    time::{Duration, Instant},
};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_FRAME: usize = 4 + 1 + 255 + 2; // Largest CONNECT, greeting is at most 257.

pub(super) struct Reply {
    bytes: [u8; 10],
    offset: usize,
}

impl Reply {
    fn method(method: u8) -> Self {
        let mut bytes = [0; 10];
        bytes[8..].copy_from_slice(&[5, method]);
        Self { bytes, offset: 8 }
    }

    pub fn connect(code: u8) -> Self {
        // direct-tcpip exposes no server-side BND.ADDR or BND.PORT.
        Self { bytes: [5, code, 0, 1, 0, 0, 0, 0, 0, 0], offset: 0 }
    }

    pub fn failure(kind: ErrorKind) -> Self {
        Self::connect(match kind {
            ErrorKind::PermissionDenied => 2,
            ErrorKind::NetworkUnreachable => 3,
            ErrorKind::HostUnreachable | ErrorKind::NotFound => 4,
            ErrorKind::ConnectionRefused => 5,
            _ => 1,
        })
    }

    pub fn send(&mut self, stream: &mut impl Write) -> io::Result<()> {
        while self.offset < self.bytes.len() {
            let n = stream.write(&self.bytes[self.offset..])?;
            if n == 0 { return Err(ErrorKind::WriteZero.into()); }
            self.offset += n;
        }
        Ok(())
    }
}

pub(super) enum Request {
    Connect(String, u16),
    Reject(Reply),
}

pub(super) struct Handshake {
    deadline: Instant,
    frame: [u8; MAX_FRAME],
    used: usize,
    method: Option<Reply>,
}

impl Handshake {
    pub fn new(now: Instant) -> Self {
        Self {
            deadline: now + HANDSHAKE_TIMEOUT, frame: [0; MAX_FRAME], used: 0,
            method: Some(Reply::method(0)),
        }
    }

    // Read exactly the current field. Never consume pipelined application data.
    // On WouldBlock the cursor and any partially sent reply survive the retry.
    fn fill(&mut self, stream: &mut impl Read, size: usize) -> io::Result<()> {
        while self.used < size {
            let n = stream.read(&mut self.frame[self.used..size])?;
            if n == 0 { return Err(ErrorKind::UnexpectedEof.into()); }
            self.used += n;
        }
        Ok(())
    }

    pub fn poll(&mut self, stream: &mut (impl Read + Write), now: Instant) -> io::Result<Request> {
        if now >= self.deadline { return Err(ErrorKind::TimedOut.into()); }
        if self.method.is_some() {
            self.fill(stream, 1)?;
            if self.frame[0] != 5 { return Ok(Request::Reject(Reply::method(0xff))); }
            self.fill(stream, 2)?;
            let end = 2 + self.frame[1] as usize;
            self.fill(stream, end)?;
            if !self.frame[2..end].contains(&0) {
                return Ok(Request::Reject(Reply::method(0xff)));
            }
            self.method.as_mut().unwrap().send(stream)?;
            self.method = None;
            self.used = 0;
        }

        self.fill(stream, 1)?;
        if self.frame[0] != 5 { return Ok(Request::Reject(Reply::connect(1))); }
        self.fill(stream, 4)?;
        if self.frame[2] != 0 { return Err(ErrorKind::InvalidData.into()); }
        if self.frame[1] != 1 { return Ok(Request::Reject(Reply::connect(7))); }
        let (host, end) = match self.frame[3] {
            1 => {
                self.fill(stream, 10)?;
                let ip: [u8; 4] = self.frame[4..8].try_into().unwrap();
                (Ipv4Addr::from(ip).to_string(), 10)
            }
            3 => {
                self.fill(stream, 5)?;
                let len = self.frame[4] as usize;
                if len == 0 { return Err(ErrorKind::InvalidData.into()); }
                self.fill(stream, 7 + len)?;
                let host = std::str::from_utf8(&self.frame[5..5 + len])
                    .map_err(|_| ErrorKind::InvalidData)?;
                // Preserve case and a final root dot. Reject control bytes,
                // embedded NULs, empty labels and non-DNS address syntax.
                let name = host.strip_suffix('.').unwrap_or(host);
                if name.len() > 253 || name.split('.').any(|label| {
                    label.is_empty() || label.len() > 63 || label.starts_with('-') ||
                    label.ends_with('-') || !label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                }) {
                    return Err(ErrorKind::InvalidData.into());
                }
                (host.to_owned(), 7 + len)
            }
            4 => {
                self.fill(stream, 22)?;
                let ip: [u8; 16] = self.frame[4..20].try_into().unwrap();
                (Ipv6Addr::from(ip).to_string(), 22)
            }
            _ => return Ok(Request::Reject(Reply::connect(8))),
        };
        let port = u16::from_be_bytes([self.frame[end - 2], self.frame[end - 1]]);
        if port == 0 { return Err(ErrorKind::InvalidData.into()); }
        Ok(Request::Connect(host, port))
    }
}

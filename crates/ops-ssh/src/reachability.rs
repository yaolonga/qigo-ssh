//! Manual TCP check of a saved route's entry point. Never starts SSH.
use crate::{Result, Route};
use serde::Serialize;
use std::{
    io::{self, ErrorKind},
    net::{SocketAddr, TcpStream, ToSocketAddrs},
    sync::{atomic::{AtomicUsize, Ordering}, mpsc},
    thread,
    time::{Duration, Instant},
};

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_ACTIVE: usize = 4;
static ACTIVE: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReachabilityError { Timeout, Refused, Dns, Other }

impl ReachabilityError {
    fn message(self) -> &'static str {
        match self {
            Self::Timeout => "检测超时",
            Self::Refused => "连接被拒绝",
            Self::Dns => "DNS 解析失败",
            Self::Other => "其他网络错误",
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reachability {
    pub checked_name: String,
    pub is_jump: bool,
    pub reachable: bool,
    pub latency_ms: u64,
    pub error: Option<ReachabilityError>,
    pub message: &'static str,
}

type Outcome = std::result::Result<(), ReachabilityError>;

fn probe(addresses: io::Result<impl Iterator<Item = SocketAddr>>, deadline: Instant) -> Outcome {
    use ReachabilityError::*;
    let mut last = Dns;
    for addr in addresses.map_err(|_| Dns)? {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() { return Err(Timeout); }
        match TcpStream::connect_timeout(&addr, remaining) {
            Ok(_) => return Ok(()), // Close immediately, without reading or writing.
            Err(e) => last = match e.kind() {
                ErrorKind::TimedOut => Timeout,
                ErrorKind::ConnectionRefused => Refused,
                _ => Other,
            },
        }
    }
    Err(last)
}

struct Slot;

impl Drop for Slot {
    fn drop(&mut self) { ACTIVE.fetch_sub(1, Ordering::Relaxed); }
}

impl Route {
    pub fn check_reachability(&self, timeout: Option<Duration>) -> Result<Reachability> {
        let first = &self.profiles()[0];
        let host = first.host.clone();
        let port = first.port;
        let timeout = timeout.unwrap_or(DEFAULT_TIMEOUT).min(MAX_TIMEOUT);
        let start = Instant::now();
        let deadline = start + timeout;

        // The system resolver cannot be cancelled. Keep its slot until it exits,
        // and never start a late TCP attempt after the shared deadline.
        let previous = ACTIVE.fetch_add(1, Ordering::Relaxed);
        let slot = Slot;
        if previous >= MAX_ACTIVE { return Err("已有 4 项检测进行中，请稍后重试".into()); }
        let (tx, rx) = mpsc::channel();
        thread::Builder::new().name("tcp-health".into()).spawn(move || {
            let outcome = probe((host.as_str(), port).to_socket_addrs(), deadline);
            drop(slot);
            let _ = tx.send(outcome);
        }).map_err(|_| "无法启动检测任务")?;

        let error = match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(outcome) => outcome.err(),
            Err(mpsc::RecvTimeoutError::Timeout) => Some(ReachabilityError::Timeout),
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("检测任务中断".into()),
        };
        Ok(Reachability {
            checked_name: first.name.clone(),
            is_jump: self.profiles().len() > 1,
            reachable: error.is_none(),
            latency_ms: start.elapsed().as_millis() as u64,
            error,
            message: error.map_or("TCP 可达", ReachabilityError::message),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Store;
    use serde_json::json;
    use std::{fs, io::Read, net::TcpListener};

    fn saved(port: u16) -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let db = Store(dir.path().into());
        let mut rows = Vec::new();
        for (name, jump) in [("入口", None), ("中转", Some("入口")), ("目标", Some("中转"))] {
            rows.push(json!({
                "id":name, "name":name, "jumpProfileId":jump, "host":"127.0.0.1",
                "port":if jump.is_none() { port } else { 1 },
                "auth":"password", "username":"fake"
            }));
        }
        fs::write(db.file(), json!(rows).to_string()).unwrap();
        (dir, db)
    }

    #[test]
    fn loopback_returns_latency_sends_nothing_and_preserves_file() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let (_dir, db) = saved(listener.local_addr().unwrap().port());
        let before = fs::read(db.file()).unwrap();
        let result = db.route("入口").unwrap().check_reachability(None).unwrap();
        assert!(result.reachable && !result.is_jump && result.error.is_none());
        assert_eq!(result.checked_name, "入口");
        assert_eq!(json!(result)["latencyMs"].as_u64(), Some(result.latency_ms));
        let (mut peer, _) = listener.accept().unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
        assert_eq!(peer.read(&mut [0; 1]).unwrap(), 0);
        assert_eq!(fs::read(db.file()).unwrap(), before);
    }

    #[test]
    fn closed_loopback_port_is_refused() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let (_dir, db) = saved(listener.local_addr().unwrap().port());
        drop(listener);
        let result = db.route("入口").unwrap().check_reachability(None).unwrap();
        assert!(!result.reachable);
        assert_eq!(result.error, Some(ReachabilityError::Refused));
        assert_eq!(result.message, "连接被拒绝");
    }

    #[test]
    fn failed_or_empty_resolution_is_dns_without_external_lookup() {
        let failure = io::Error::from(ErrorKind::NotFound);
        let deadline = Instant::now() + DEFAULT_TIMEOUT;
        for addresses in [Err(failure), Ok(std::iter::empty::<SocketAddr>())] {
            assert_eq!(probe(addresses, deadline), Err(ReachabilityError::Dns));
        }
    }

    #[test]
    fn expired_budget_stops_before_tcp() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        assert_eq!(probe(Ok(std::iter::once(addr)), Instant::now()), Err(ReachabilityError::Timeout));
        listener.set_nonblocking(true).unwrap();
        assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }

    #[test]
    fn multihop_checks_only_the_outermost_listener() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let (_dir, db) = saved(listener.local_addr().unwrap().port());
        let result = db.route("目标").unwrap().check_reachability(None).unwrap();
        assert!(result.reachable && result.is_jump);
        assert_eq!(result.checked_name, "入口");
        listener.set_nonblocking(true).unwrap();
        listener.accept().unwrap();
        assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }
}

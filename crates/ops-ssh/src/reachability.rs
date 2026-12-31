//! Manual TCP check of a saved route's entry point. Never starts SSH.
use crate::{Profile, Result, Route};
use serde::Serialize;
use std::{
    collections::HashSet,
    io::{self, ErrorKind},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, ToSocketAddrs},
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

impl Reachability {
    fn completed(
        name: &str, is_jump: bool, budget: Duration, elapsed: Duration,
        error: Option<ReachabilityError>,
    ) -> Self {
        // Compare before truncating to milliseconds. A queued answer may
        // arrive at the deadline, even when recv_timeout returned Ok.
        let error = if elapsed >= budget { Some(ReachabilityError::Timeout) } else { error };
        Self {
            checked_name: name.to_owned(),
            is_jump,
            reachable: error.is_none(),
            latency_ms: u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
            error,
            message: error.map_or("TCP 可达", ReachabilityError::message),
        }
    }

    /// Band key for a completed check, matching the desktop's reachabilityBands.ts.
    /// Keep the original elapsed time and the existing JSON fields intact.
    pub fn latency_band(&self) -> &'static str {
        const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
        match self.latency_ms {
            ms if ms > MAX_SAFE_INTEGER => "unknown",
            _ if !self.reachable => "unreachable",
            0..=19 => "fast",
            20..=99 => "normal",
            100..=299 => "slow",
            _ => "verySlow",
        }
    }
}

type Outcome = std::result::Result<(), ReachabilityError>;

// Some system resolvers accept integer, abbreviated, octal or hex IPv4 spellings.
fn numeric_component(label: &str) -> bool {
    match label.strip_prefix("0x").or_else(|| label.strip_prefix("0X")) {
        // A bare prefix is a truncated number in an otherwise numeric address.
        Some(hex) => hex.bytes().all(|b| b.is_ascii_hexdigit()),
        None => label.bytes().all(|b| b.is_ascii_digit()),
    }
}

// checkedName is displayed verbatim. Reject hidden controls, reserved
// default-ignorables and noncharacters, keeping joiners and selectors with text.
fn valid_checked_name(name: &str) -> bool {
    if name.len() > 128 || crate::contains_text_controls(name) { return false; }
    let mut has_text = false;
    for c in name.chars() {
        match c {
            '\u{00ad}' | '\u{034f}' | '\u{17b4}'..='\u{17b5}' | '\u{180e}' | '\u{200b}' |
            '\u{2060}'..='\u{2065}' | '\u{206a}'..='\u{206f}' |
            '\u{feff}' | '\u{fff0}'..='\u{fffb}' |
            '\u{13430}'..='\u{1343f}' | '\u{1bca0}'..='\u{1bca3}' |
            '\u{1d173}'..='\u{1d17a}' |
            // Leave U+E0100..U+E01EF for the supplementary selectors below.
            '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}' => return false,
            // Unicode reserves 32 noncharacters here and two at the end of each plane.
            '\u{fdd0}'..='\u{fdef}' => return false,
            _ if (c as u32 & 0xffff) >= 0xfffe => return false,
            // Prepended format marks can accompany e.g. Arabic numbers,
            // but cannot supply the only text in a name.
            '\u{0600}'..='\u{0605}' | '\u{06dd}' | '\u{070f}' |
            '\u{0890}'..='\u{0891}' | '\u{08e2}' | '\u{110bd}' | '\u{110cd}' |
            // Hangul fillers and blank Braille don't make a visible name.
            '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
            '\u{200c}' | '\u{200d}' | '\u{180b}'..='\u{180d}' | '\u{180f}' |
            '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}' => {}
            _ if !c.is_whitespace() => has_text = true,
            _ => {}
        }
    }
    has_text
}

fn timeout_budget(timeout: Option<Duration>) -> Duration {
    timeout.unwrap_or(DEFAULT_TIMEOUT).min(MAX_TIMEOUT)
}

impl Profile {
    /// Validate this candidate first hop and return its effective check budget.
    /// This does no I/O and needs neither login details nor a stored route.
    pub fn reachability_budget(&self, timeout: Option<Duration>) -> Result<Duration> {
        ops_core::validate_host_port(&self.host, self.port)?;
        if self.host.split('.').all(numeric_component) && self.host.parse::<Ipv4Addr>().is_err() {
            return Err("请填写有效的目标 IPv4 地址".into());
        }
        if !valid_checked_name(&self.name) {
            return Err("检测入口名称无效".into());
        }
        Ok(timeout_budget(timeout))
    }
}

impl Reachability {
    /// Classify a resolver result using the caller's connector and deadline.
    /// Skip IPv4 0/8, IPv6 unspecified, multicast, IPv4 limited broadcast and port zero.
    /// The connector receives the original first address and remaining time
    /// for each distinct endpoint.
    pub fn probe_resolved(
        addresses: io::Result<impl IntoIterator<Item = SocketAddr>>,
        deadline: Instant,
        connect: impl FnMut(&SocketAddr, Duration) -> io::Result<()>,
    ) -> std::result::Result<(), ReachabilityError> {
        use ReachabilityError::*;
        if Instant::now() >= deadline { return Err(Timeout); }
        let addresses = addresses.map_err(|_| Dns)?.into_iter();
        let remaining = || deadline.saturating_duration_since(Instant::now());
        Self::probe_addresses(addresses, remaining, connect)
    }

    fn probe_addresses(
        mut addresses: impl Iterator<Item = SocketAddr>,
        remaining: impl Fn() -> Duration,
        mut connect: impl FnMut(&SocketAddr, Duration) -> io::Result<()>,
    ) -> Outcome {
        use ReachabilityError::*;
        let mut outcome = Err(Dns);
        let mut seen = HashSet::new();
        // A failed connect can exhaust the budget. Check before polling even
        // a lazy iterator, then again after fetching and deduplicating.
        while !remaining().is_zero() {
            let Some(addr) = addresses.next() else { break; };
            // IPv4 "this network" (RFC 1122 §3.2.1.3) is not a destination.
            // Canonicalize only mapped addresses, leaving NAT64 intact.
            let ip = addr.ip().to_canonical();
            let invalid = match ip {
                IpAddr::V4(v4) => v4.octets()[0] == 0 || v4.is_broadcast(),
                IpAddr::V6(v6) => v6.is_unspecified(),
            };
            if addr.port() == 0 || ip.is_multicast() || invalid { continue; }
            // Share a key for IPv4 and its mapped alias. Keep the interface
            // scope, ignore flow info and pass the original address to TCP.
            let scope = match addr {
                SocketAddr::V4(_) => 0,
                SocketAddr::V6(v6) => v6.scope_id(),
            };
            if !seen.insert((ip, addr.port(), scope)) { continue; }
            let timeout = remaining();
            if timeout.is_zero() { return Err(Timeout); }
            outcome = connect(&addr, timeout).map_err(|e| match e.kind() {
                ErrorKind::TimedOut => Timeout,
                ErrorKind::ConnectionRefused => Refused,
                _ => Other,
            });
            if outcome.is_ok() { break; }
        }
        if remaining().is_zero() { Err(Timeout) } else { outcome }
    }
}

struct Slot<'a>(&'a AtomicUsize);

impl<'a> Slot<'a> {
    fn acquire(active: &'a AtomicUsize) -> Result<Self> {
        active.try_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
            (count < MAX_ACTIVE).then(|| count + 1)
        }).map_err(|_| "已有 4 项检测进行中，请稍后重试")?;
        Ok(Self(active))
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) { self.0.fetch_sub(1, Ordering::Relaxed); }
}

// The system resolver cannot be cancelled. Keep its slot until it exits,
// even when the caller has already timed out.
fn run_until(
    deadline: Instant,
    work: impl FnOnce() -> Outcome + Send + 'static,
) -> Result<Option<ReachabilityError>> {
    let slot = Slot::acquire(&ACTIVE)?;
    let (tx, rx) = mpsc::channel();
    thread::Builder::new().name("tcp-health".into()).spawn(move || {
        let outcome = if Instant::now() < deadline { work() } else { Err(ReachabilityError::Timeout) };
        drop(slot);
        let _ = tx.send(outcome);
    }).map_err(|_| "无法启动检测任务")?;

    match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(outcome) => Ok(outcome.err()),
        Err(mpsc::RecvTimeoutError::Timeout) => Ok(Some(ReachabilityError::Timeout)),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("检测任务中断".into()),
    }
}

impl Route {
    pub fn check_reachability(&self, timeout: Option<Duration>) -> Result<Reachability> {
        self.check_with(
            timeout,
            |host, port| (host, port).to_socket_addrs(),
            |addr, remaining| TcpStream::connect_timeout(addr, remaining).map(drop),
        )
    }

    fn check_with<A: IntoIterator<Item = SocketAddr>>(
        &self,
        timeout: Option<Duration>,
        resolve: impl FnOnce(&str, u16) -> io::Result<A> + Send + 'static,
        connect: impl FnMut(&SocketAddr, Duration) -> io::Result<()> + Send + 'static,
    ) -> Result<Reachability> {
        let first = self.profiles().first().ok_or("连接不存在")?;
        let timeout = first.reachability_budget(timeout)?;
        let (error, elapsed) = if timeout.is_zero() {
            // Do not occupy a slot or start a potentially blocking DNS lookup.
            (Some(ReachabilityError::Timeout), Duration::ZERO)
        } else {
            let host = first.host.clone();
            let port = first.port;
            let start = Instant::now();
            let deadline = start + timeout;
            let error = run_until(deadline, move || {
                Reachability::probe_resolved(resolve(&host, port), deadline, connect)
            })?;
            (error, start.elapsed())
        };
        Ok(Reachability::completed(&first.name, self.profiles().len() > 1, timeout, elapsed, error))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Store;
    use serde_json::json;
    use std::{cell::Cell, fs, io::Read, net::TcpListener};

    fn fake_io_detail() -> String {
        ["fixture-user", ":", "fixture-", "secret", "@", "host.invalid"].concat()
    }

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
        let failure = io::Error::new(ErrorKind::NotFound, fake_io_detail());
        let deadline = Instant::now() + DEFAULT_TIMEOUT;
        for addresses in [Err(failure), Ok(std::iter::empty::<SocketAddr>())] {
            let error = Reachability::probe_resolved(addresses, deadline, |_, _| {
                panic!("unexpected TCP attempt")
            }).unwrap_err();
            assert_eq!(error, ReachabilityError::Dns);
            assert_eq!(json!(error), "dns");
            assert_eq!(error.message(), "DNS 解析失败");
        }
    }

    #[test]
    fn zero_budget_skips_resolution_and_tcp() {
        let (_dir, db) = saved(22);
        let result = db.route("入口").unwrap().check_with(
            Some(Duration::ZERO),
            |_, _| -> io::Result<[SocketAddr; 0]> { panic!("unexpected DNS lookup") },
            |_, _| panic!("unexpected TCP attempt"),
        ).unwrap();
        assert_eq!(result.error, Some(ReachabilityError::Timeout));
        assert_eq!(result.latency_ms, 0);
    }

    #[test]
    fn exact_deadline_overrides_queued_success_and_failure_before_ms_rounding() {
        let tick = Duration::from_nanos(1);
        let budget = Duration::from_millis(20) + tick;
        for error in [None, Some(ReachabilityError::Refused), Some(ReachabilityError::Dns)] {
            let before = Reachability::completed("入口", false, budget, budget - tick, error);
            assert_eq!(before.error, error);
            assert_eq!(before.reachable, error.is_none());
            assert_eq!(before.latency_ms, 20);
            for elapsed in [budget, budget + tick] {
                let late = Reachability::completed("入口", false, budget, elapsed, error);
                assert_eq!(late.latency_ms, before.latency_ms);
                assert_eq!(late.error, Some(ReachabilityError::Timeout));
                assert_eq!(late.message, "检测超时");
                assert_eq!(late.latency_band(), "unreachable");
            }
        }
    }

    #[test]
    fn elapsed_time_floors_at_band_edges_and_never_wraps() {
        let tick = Duration::from_nanos(1);
        for (ms, lower, upper) in [(20, "fast", "normal"), (100, "normal", "slow"),
                                   (300, "slow", "verySlow")] {
            let edge = Duration::from_millis(ms);
            for (elapsed, expected, band) in [
                (edge - tick, ms - 1, lower), (edge, ms, upper), (edge + tick, ms, upper),
            ] {
                let result = Reachability::completed("入口", false, MAX_TIMEOUT, elapsed, None);
                assert_eq!(json!(result)["latencyMs"], expected);
                assert_eq!(result.latency_band(), band);
            }
        }
        let huge = Reachability::completed("入口", false, MAX_TIMEOUT, Duration::MAX, None);
        assert_eq!(huge.latency_ms, u64::MAX);
        assert_eq!(huge.error, Some(ReachabilityError::Timeout));
        assert_eq!(huge.latency_band(), "unknown");
    }

    #[test]
    fn elapsed_milliseconds_saturate_at_the_first_out_of_range_integer() {
        let limit = Duration::from_millis(u64::MAX);
        let ms = Duration::from_millis(1);
        for (elapsed, expected) in [
            (limit - ms, u64::MAX - 1), (limit, u64::MAX), (limit + ms, u64::MAX),
        ] {
            let result = Reachability::completed("入口", false, MAX_TIMEOUT, elapsed, None);
            assert_eq!(json!(result)["latencyMs"].as_u64(), Some(expected));
            assert_eq!(result.latency_band(), "unknown");
        }
    }

    #[test]
    fn fifth_check_never_reserves_a_slot_and_a_released_slot_is_reusable() {
        // Keep concurrent test runs independent of real worker slots.
        let active = AtomicUsize::new(0);
        let mut held: Vec<_> = (0..4).map(|_| Slot::acquire(&active).unwrap()).collect();
        assert_eq!(active.load(Ordering::Relaxed), 4);
        assert_eq!(Slot::acquire(&active).err().as_deref(), Some("已有 4 项检测进行中，请稍后重试"));
        assert_eq!(active.load(Ordering::Relaxed), 4);
        drop(held.pop().unwrap());
        let replacement = Slot::acquire(&active).unwrap();
        assert_eq!(active.load(Ordering::Relaxed), 4);
        drop((held, replacement));
        assert_eq!(active.load(Ordering::Relaxed), 0);

        let saturated = AtomicUsize::new(usize::MAX);
        assert!(Slot::acquire(&saturated).is_err());
        assert_eq!(saturated.load(Ordering::Relaxed), usize::MAX);
    }

    #[test]
    fn resolver_and_tcp_details_never_enter_serialized_jump_results() {
        let (_dir, db) = saved(1);
        let route = db.route("目标").unwrap();
        for (kind, wire, message) in [
            (None, "dns", "DNS 解析失败"),
            (Some(ErrorKind::ConnectionRefused), "refused", "连接被拒绝"),
            (Some(ErrorKind::TimedOut), "timeout", "检测超时"),
            (Some(ErrorKind::InvalidData), "other", "其他网络错误"),
        ] {
            let result = route.check_with(
                Some(Duration::MAX),
                move |_, _| match kind {
                    None => Err(io::Error::new(ErrorKind::NotFound, fake_io_detail())),
                    Some(_) => Ok([SocketAddr::from(([192, 0, 2, 1], 1))]),
                },
                move |_, _| Err(io::Error::new(kind.unwrap(), fake_io_detail())),
            ).unwrap();
            assert_eq!(json!(result), json!({
                "checkedName": "入口", "isJump": true, "reachable": false,
                "latencyMs": result.latency_ms, "error": wire, "message": message,
            }));
        }
    }

    #[test]
    fn budget_is_capped_before_deadline_arithmetic_and_passed_to_the_entry_only() {
        assert_eq!(timeout_budget(None), Duration::from_secs(3));
        for value in [Duration::ZERO, Duration::from_nanos(1), Duration::from_secs(10)] {
            assert_eq!(timeout_budget(Some(value)), value);
        }
        for value in [Duration::from_millis(10_001), Duration::MAX] {
            assert_eq!(timeout_budget(Some(value)), Duration::from_secs(10));
        }

        let (_dir, db) = saved(65535);
        let addr = SocketAddr::from(([192, 0, 2, 1], 65535));
        let result = db.route("目标").unwrap().check_with(
            Some(Duration::MAX),
            move |host, port| {
                assert_eq!((host, port), ("127.0.0.1", 65535));
                Ok([addr])
            },
            move |peer, remaining| {
                assert_eq!(*peer, addr);
                assert!(!remaining.is_zero() && remaining <= MAX_TIMEOUT);
                Ok(())
            },
        ).unwrap();
        assert!(result.reachable && result.is_jump && result.error.is_none());
        assert_eq!(result.checked_name, "入口");
        assert_eq!(result.message, "TCP 可达");
    }

    #[test]
    fn tcp_errors_report_only_the_public_category_and_message() {
        use ReachabilityError::*;
        let addr = SocketAddr::from(([192, 0, 2, 1], 22));
        for (kind, expected, wire, message) in [
            (ErrorKind::TimedOut, Timeout, "timeout", "检测超时"),
            (ErrorKind::ConnectionRefused, Refused, "refused", "连接被拒绝"),
            (ErrorKind::PermissionDenied, Other, "other", "其他网络错误"),
            (ErrorKind::ConnectionReset, Other, "other", "其他网络错误"),
        ] {
            let error = Reachability::probe_resolved(Ok([addr]), Instant::now() + DEFAULT_TIMEOUT, |_, _| {
                Err(io::Error::new(kind, fake_io_detail()))
            }).unwrap_err();
            assert_eq!(error, expected);
            assert_eq!(json!(error), wire);
            assert_eq!(error.message(), message);
        }
    }

    #[test]
    fn repeated_answers_preserve_first_seen_order_and_last_distinct_failure() {
        let v4 = SocketAddr::from(([192, 0, 2, 1], 22));
        let v6 = "[2001:db8::1]:22".parse().unwrap();
        let mut attempts = Vec::new();
        let mut previous = DEFAULT_TIMEOUT;
        let deadline = Instant::now() + DEFAULT_TIMEOUT;
        let outcome = Reachability::probe_resolved(Ok([v6, v6, v4, v6]), deadline, |peer, remaining| {
            attempts.push(*peer);
            assert!(!remaining.is_zero() && remaining <= previous);
            previous = remaining;
            let kind = if *peer == v4 { ErrorKind::ConnectionRefused } else { ErrorKind::TimedOut };
            Err(kind.into())
        });
        assert_eq!(attempts, [v6, v4]);
        assert_eq!(outcome, Err(ReachabilityError::Refused));
    }

    #[test]
    fn distinct_ports_are_kept_and_first_success_stops_the_check() {
        let first = SocketAddr::from(([192, 0, 2, 1], 22));
        let second = SocketAddr::from(([192, 0, 2, 1], 2222));
        let third = SocketAddr::from(([192, 0, 2, 2], 22));
        let mut attempts = Vec::new();
        let outcome = Reachability::probe_resolved(Ok([first, first, second, third]), Instant::now() + DEFAULT_TIMEOUT,
            |peer, _| {
                attempts.push(*peer);
                if *peer == first { Err(ErrorKind::ConnectionRefused.into()) } else { Ok(()) }
            });
        assert_eq!(outcome, Ok(()));
        assert_eq!(attempts, [first, second]);
    }

    #[test]
    fn expired_budget_stops_before_tcp() {
        let addr = SocketAddr::from(([192, 0, 2, 1], 22));
        let outcome = Reachability::probe_resolved(Ok([addr]), Instant::now(), |_, _| {
            panic!("unexpected TCP attempt")
        });
        assert_eq!(outcome, Err(ReachabilityError::Timeout));
    }

    #[test]
    fn connector_using_the_last_nanosecond_leaves_the_tail_unread() {
        let first = SocketAddr::from(([192, 0, 2, 1], 22));
        let tail = SocketAddr::from(([192, 0, 2, 2], 22));
        for reply in [Ok(()), Err(ErrorKind::ConnectionRefused.into())] {
            let mut answers = [first, tail].into_iter();
            let left = Cell::new(Duration::from_nanos(1));
            let mut reply = Some(reply);
            let result = Reachability::probe_addresses(&mut answers, || left.get(), |addr, timeout| {
                assert_eq!(*addr, first);
                assert_eq!(timeout, Duration::from_nanos(1));
                left.set(Duration::ZERO);
                reply.take().unwrap()
            });
            assert_eq!(result, Err(ReachabilityError::Timeout));
            assert_eq!(answers.as_slice(), &[tail]);
        }
    }

    #[test]
    fn budget_can_expire_while_polling_a_lazy_answer_or_its_end() {
        let first = SocketAddr::from(([192, 0, 2, 1], 22));
        let second = SocketAddr::from(([192, 0, 2, 2], 22));
        for last in [None, Some(first), Some(second)] {
            let left = Cell::new(DEFAULT_TIMEOUT);
            let mut answers = [Some(first), last].into_iter();
            let stream = std::iter::from_fn(|| {
                let answer = answers.next().expect("polled past the deadline");
                left.set(Duration::from_nanos(answers.len() as u64));
                answer
            });
            let result = Reachability::probe_addresses(stream, || left.get(), |addr, timeout| {
                assert_eq!(*addr, first);
                assert_eq!(timeout, Duration::from_nanos(1));
                Err(ErrorKind::ConnectionRefused.into())
            });
            assert_eq!(result, Err(ReachabilityError::Timeout));
        }
    }

    #[test]
    fn skipping_wildcards_and_mapped_duplicates_spends_the_same_budget() {
        let first = SocketAddr::from(([192, 0, 2, 1], 22));
        let alias = "[::ffff:192.0.2.1]:22".parse().unwrap();
        let wildcard = SocketAddr::from(([0; 4], 22));
        let last = SocketAddr::from(([192, 0, 2, 2], 22));
        let tick = Duration::from_nanos(1);
        for budget in [4, 5] {
            let left = Cell::new(tick * budget);
            let answers = [first, wildcard, alias, last].into_iter().inspect(|_| {
                left.set(left.get() - tick);
            });
            let mut calls = Vec::new();
            let result = Reachability::probe_addresses(answers, || left.get(), |addr, timeout| {
                calls.push((*addr, timeout));
                if *addr == last { Ok(()) } else { Err(ErrorKind::ConnectionRefused.into()) }
            });
            if budget == 4 {
                assert_eq!(calls, [(first, tick * 3)]);
                assert_eq!(result, Err(ReachabilityError::Timeout));
            } else {
                assert_eq!(calls, [(first, tick * 4), (last, tick)]);
                assert_eq!(result, Ok(()));
            }
        }
    }

    #[test]
    fn deadline_on_the_last_skipped_group_address_precedes_empty_resolution() {
        let group = "[ff02::1]:1".parse().unwrap();
        let broadcast = "[::ffff:255.255.255.255]:1".parse().unwrap();
        let tick = Duration::from_nanos(1);
        for (budget, error) in [(2, ReachabilityError::Timeout), (3, ReachabilityError::Dns)] {
            let left = Cell::new(tick * budget);
            let mut answers = [Some(group), Some(broadcast), None].into_iter();
            let stream = std::iter::from_fn(|| {
                let answer = answers.next().expect("polled past end");
                if answer.is_some() { left.set(left.get() - tick); }
                answer
            });
            let result = Reachability::probe_addresses(stream, || left.get(), |_, _| {
                panic!("unexpected TCP attempt")
            });
            assert_eq!(result, Err(error));
            assert_eq!(answers.len(), usize::from(budget == 2));
        }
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

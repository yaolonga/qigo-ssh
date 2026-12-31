//! Exercise the private relay with the real Profile type and in-memory peers.
//! Keep the library API private while compiling the same implementation here.
use ops_ssh::{Profile, Result};
use serde_json::json;
use std::io::{self, ErrorKind, Read, Write};

#[path = "../src/bridge.rs"]
mod bridge;
use bridge::{progress, Pending};

const BLOCK: usize = 16 * 1024;
const FAKE_DETAIL: &str = "fixture-password=假数据🔒\nfixture-token=demo";

fn profile(host: &str, port: u16) -> Profile {
    serde_json::from_value(json!({
        "id": "next", "name": "下一跳🧭", "host": host, "port": port,
        "username": "demo", "auth": "password", "jumpProfileId": "first"
    })).unwrap()
}

fn host_with_last_label(len: usize) -> String {
    let label = "a".repeat(63);
    format!("{label}.{label}.{label}.{}", "b".repeat(len))
}

#[test]
fn attach_rejects_embedded_nul_before_libssh2() {
    // Unconnected sessions. A NUL also prevents CString conversion in ssh2.
    let parent = ssh2::Session::new().unwrap();
    let mut next = ssh2::Session::new().unwrap();
    let dest = profile("demo.invalid\0fixture-password", 22);
    let error = bridge::Bridges::default().attach(parent, &mut next, &dest).unwrap_err();
    assert_eq!(error, dest.validate().unwrap_err());
}

#[test]
fn invalid_targets_are_rejected_without_calling_the_opener() {
    let long_label = "a".repeat(64);
    let long_host = host_with_last_label(62);
    let huge = "假数据".repeat(32 * 1024);
    assert_eq!(long_host.len(), 254);
    for (host, port) in [
        ("", 22), (" \t", 22), ("\u{3000}", 22), ("demo.invalid", 0),
        ("例子.invalid", 22), ("demo\0.invalid", 22), ("a..b", 22),
        ("a\nb", 22), (FAKE_DETAIL, 22), (&long_label, 22), (&long_host, 22), (&huge, 22),
    ] {
        let dest = profile(host, port);
        let error = bridge::open_channel::<()>(&dest, |_, _| panic!("invalid target reached opener"))
            .unwrap_err();
        assert_eq!(error, "请填写主机名或 IP 地址和有效端口 (1–65535)");
        assert_eq!(error, dest.validate().unwrap_err());
    }
}

#[test]
fn valid_limits_are_forwarded_verbatim_and_the_channel_is_returned() {
    let max_host = host_with_last_label(61);
    assert_eq!(max_host.len(), 253);
    for (host, port) in [("Demo_1.invalid", 1), ("2001:db8::1", 22), (max_host.as_str(), u16::MAX)] {
        let dest = profile(host, port);
        dest.validate().unwrap();
        let channel = bridge::open_channel(&dest, |actual_host, actual_port| {
            assert_eq!((actual_host, actual_port), (host, port));
            Ok(b"fake channel")
        }).unwrap();
        assert_eq!(channel, b"fake channel");
    }
}

#[test]
fn channel_open_errors_never_echo_peer_diagnostics() {
    for code in [-22, i32::MIN, i32::MAX] {
        let dest = profile("demo.invalid", 22);
        let error = bridge::open_channel::<()>(&dest, |_, _| {
            Err(ssh2::Error::new(ssh2::ErrorCode::Session(code), FAKE_DETAIL))
        }).unwrap_err();
        assert_eq!(error, "无法打开 direct-tcpip 通道，请检查跳板机转发权限和下一跳地址");
    }
}

#[test]
fn out_of_range_or_untyped_ports_never_reach_the_bridge() {
    let mut value = json!(profile("demo.invalid", 22));
    for port in [json!(-1), json!(65536), json!(u64::MAX), json!(22.5),
                 json!("22"), json!(false), json!(null)] {
        value["port"] = port;
        assert!(serde_json::from_value::<Profile>(value.clone()).is_err());
    }
}

#[test]
fn empty_read_is_eof_without_a_write_and_idle_reads_are_retryable() {
    let mut pending = Pending::new();
    let mut sink = Failed(ErrorKind::BrokenPipe);
    for kind in [ErrorKind::WouldBlock, ErrorKind::Interrupted] {
        assert!(!progress(pending.step(&mut Failed(kind), &mut sink)).unwrap());
    }
    let error = progress(pending.step(&mut io::empty(), &mut sink)).unwrap_err();
    assert_eq!(error.kind(), ErrorKind::UnexpectedEof);
}

#[test]
fn zero_and_retryable_writes_keep_the_last_byte_before_eof() {
    let mut pending = Pending::new();
    let mut source = &b"ab"[..];
    let mut first = [0];
    assert!(pending.step(&mut source, &mut &mut first[..]).unwrap());
    assert_eq!(first, [b'a']);
    assert!(!pending.step(&mut source, &mut Count(0)).unwrap());
    for kind in [ErrorKind::WouldBlock, ErrorKind::Interrupted] {
        assert!(!progress(pending.step(&mut source, &mut Failed(kind))).unwrap());
    }
    let mut rest = Vec::new();
    assert!(pending.step(&mut source, &mut rest).unwrap());
    assert_eq!(rest, b"b");
    assert_eq!(pending.step(&mut source, &mut rest).unwrap_err().kind(), ErrorKind::UnexpectedEof);
}

#[test]
fn exact_buffer_limits_drain_before_eof() {
    for len in [1, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK] {
        let data = vec![0xab; len];
        let mut source = data.as_slice();
        let mut pending = Pending::new();
        let mut output = Vec::new();
        for block in 1..=len.div_ceil(BLOCK) {
            assert!(pending.step(&mut source, &mut output).unwrap());
            assert_eq!(output.len(), (block * BLOCK).min(len));
        }
        assert_eq!(pending.step(&mut source, &mut output).unwrap_err().kind(), ErrorKind::UnexpectedEof);
        assert!(output == data);
    }
}

#[test]
fn relay_does_not_interpret_unknown_operations_or_split_utf8_as_text() {
    let mut data = vec![b'x'; BLOCK - 1];
    data.extend_from_slice("🧭中e\u{301}".as_bytes());
    data.extend_from_slice(b"\0\xff{\"op\":\"unknown\"}\r\n");
    data.extend((0..=255).cycle().take(1024 * 1024));
    let mut source = data.as_slice();
    let mut pending = Pending::new();
    let mut output = Vec::new();
    let mut scratch = [0; 997];
    while output.len() < data.len() {
        let mut slice = &mut scratch[..];
        assert!(pending.step(&mut source, &mut slice).unwrap());
        let remaining = slice.len();
        assert!(remaining < scratch.len());
        output.extend_from_slice(&scratch[..scratch.len() - remaining]);
    }
    assert!(source.is_empty());
    assert!(output == data);
    assert_eq!(pending.step(&mut source, &mut output).unwrap_err().kind(), ErrorKind::UnexpectedEof);
}

// A broken adapter can report more than the supplied slice, even in safe Rust.
struct Count(usize);

impl Read for Count {
    fn read(&mut self, _: &mut [u8]) -> io::Result<usize> { Ok(self.0) }
}

impl Write for Count {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> { Ok(self.0) }
    fn flush(&mut self) -> io::Result<()> { unreachable!() }
}

#[test]
fn impossible_reads_never_index_outside_the_buffer_or_replay_old_data() {
    for n in [BLOCK + 1, usize::MAX] {
        let mut pending = Pending::new();
        let mut sink = Vec::new();
        pending.step(&mut &b"old"[..], &mut sink).unwrap();
        let error = pending.step(&mut Count(n), &mut sink).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::InvalidData);
        pending.step(&mut &b"new"[..], &mut sink).unwrap();
        assert_eq!(sink, b"oldnew");
    }
}

#[test]
fn impossible_short_write_counts_cannot_advance_or_wrap_the_offset() {
    for n in [5, usize::MAX] {
        let mut pending = Pending::new();
        let mut source = &b"abcdef"[..];
        assert!(pending.step(&mut source, &mut Count(2)).unwrap());
        let error = pending.step(&mut source, &mut Count(n)).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::InvalidData);
        let mut sink = Vec::new();
        assert!(pending.step(&mut source, &mut sink).unwrap());
        assert_eq!(sink, b"cdef");
    }
}

struct Failed(ErrorKind);

impl Read for Failed {
    fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
        Err(io::Error::new(self.0, FAKE_DETAIL))
    }
}

impl Write for Failed {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        Err(io::Error::new(self.0, FAKE_DETAIL))
    }
    fn flush(&mut self) -> io::Result<()> { unreachable!() }
}

fn assert_redacted(error: io::Error, kind: ErrorKind) {
    assert_eq!(error.kind(), kind);
    assert!(error.get_ref().is_none());
    assert_eq!(error.to_string(), io::Error::from(kind).to_string());
}

#[test]
fn ssh2_retries_only_eagain_and_redacts_timeout_and_unknown_errors() {
    let channel_error = |code| {
        let error = ssh2::Error::new(ssh2::ErrorCode::Session(code), FAKE_DETAIL);
        progress(Err(error.into()))
    };
    assert!(!channel_error(-37).unwrap()); // LIBSSH2_ERROR_EAGAIN
    assert_redacted(channel_error(-9).unwrap_err(), ErrorKind::TimedOut);
    assert_redacted(channel_error(i32::MIN).unwrap_err(), ErrorKind::Other);
}

#[test]
fn read_write_and_control_errors_expose_only_the_kind() {
    for kind in [ErrorKind::PermissionDenied, ErrorKind::BrokenPipe,
                 ErrorKind::Unsupported, ErrorKind::Other] {
        let mut pending = Pending::new();
        let mut sink = Vec::new();
        assert_redacted(pending.step(&mut Failed(kind), &mut sink).unwrap_err(), kind);
        assert!(sink.is_empty());
        let mut source = &b"ok"[..];
        assert_redacted(pending.step(&mut source, &mut Failed(kind)).unwrap_err(), kind);
        assert_redacted(progress(Err(io::Error::new(kind, FAKE_DETAIL))).unwrap_err(), kind);
        assert!(pending.step(&mut source, &mut sink).unwrap());
        assert_eq!(sink, b"ok");
    }
}

//! Drive the complete jump relay with deterministic, nonblocking in-memory peers.
use ops_ssh::{Profile, Result};
use std::{
    collections::VecDeque,
    io::{self, ErrorKind, Read, Write},
    sync::atomic::{AtomicBool, Ordering},
};

#[allow(dead_code)]
#[path = "../src/bridge.rs"]
mod bridge;

const BLOCK: usize = 16 * 1024;

// Unscripted reads fail, so an extra read during shutdown cannot go unnoticed.
#[derive(Default)]
struct Peer<'a> {
    reads: VecDeque<io::Result<&'a [u8]>>,
    writes: VecDeque<io::Result<usize>>,
    output: Vec<u8>,
    stop_on_last_write: Option<&'a AtomicBool>,
}

impl Read for Peer<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let bytes = self.reads.pop_front().expect("unexpected read")?;
        buf[..bytes.len()].copy_from_slice(bytes);
        Ok(bytes.len())
    }
}

impl Write for Peer<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        assert!(!buf.is_empty());
        if self.writes.len() == 1 {
            if let Some(stop) = self.stop_on_last_write {
                stop.store(true, Ordering::Relaxed);
            }
        }
        let n = self.writes.pop_front().unwrap_or(Ok(buf.len()))?;
        if n <= buf.len() {
            self.output.extend_from_slice(&buf[..n]);
        }
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> { unreachable!() }
}

fn failure(kind: ErrorKind) -> io::Error {
    io::Error::new(kind, "fixture\r\n\u{202e}截断\0")
}

fn run(socket: &mut Peer<'_>, channel: &mut Peer<'_>, expected: ErrorKind) {
    let err = bridge::relay(socket, channel, &AtomicBool::new(false)).unwrap_err();
    assert_eq!(err.kind(), expected);
    assert!(err.get_ref().is_none());
}

#[test]
fn empty_socket_stops_without_polling_or_writing_the_channel() {
    let (mut socket, mut channel) = (Peer::default(), Peer::default());
    socket.reads.push_back(Ok(b""));
    run(&mut socket, &mut channel, ErrorKind::UnexpectedEof);
    assert!(socket.output.is_empty() && channel.output.is_empty());
}

#[test]
fn channel_eof_drains_only_the_buffered_outbound_suffix() {
    let (mut socket, mut channel) = (Peer::default(), Peer::default());
    let mut block = vec![0xff; BLOCK];
    block[BLOCK - 4..].copy_from_slice("🧭".as_bytes());
    socket.reads.push_back(Ok(&block));
    channel.reads.push_back(Ok(b""));
    channel.writes.extend([
        Ok(BLOCK - 3), Err(failure(ErrorKind::WouldBlock)), Ok(0),
        Err(failure(ErrorKind::Interrupted)), Ok(2), Ok(1),
    ]);
    run(&mut socket, &mut channel, ErrorKind::UnexpectedEof);
    assert!(channel.output == block);
    assert!(channel.writes.is_empty() && socket.output.is_empty());
}

#[test]
fn socket_eof_preserves_repeated_binary_records_and_truncated_utf8() {
    let (mut socket, mut channel) = (Peer::default(), Peer::default());
    let record = "重复\0\u{1b}\r\n\u{2066}\u{2028}e\u{301}".as_bytes();
    let tail = b"\xff\xf0\x9f";
    channel.reads.push_back(Ok(record));
    channel.reads.push_back(Ok(record));
    channel.reads.push_back(Ok(tail));
    for _ in 0..3 {
        socket.reads.push_back(Err(failure(ErrorKind::WouldBlock)));
    }
    socket.reads.push_back(Ok(b""));
    socket.writes.extend([Ok(record.len()), Ok(record.len()), Ok(1), Ok(2)]);
    run(&mut socket, &mut channel, ErrorKind::UnexpectedEof);
    assert_eq!(socket.output, [record, record, tail].concat());
    assert!(channel.output.is_empty());
}

#[test]
fn explicit_read_errors_abort_instead_of_draining_after_truncation() {
    for kind in [ErrorKind::UnexpectedEof, ErrorKind::InvalidData, ErrorKind::ConnectionReset] {
        let (mut socket, mut channel) = (Peer::default(), Peer::default());
        socket.reads.push_back(Ok(b"abcdef"));
        channel.writes.push_back(Ok(2));
        channel.reads.push_back(Err(failure(kind)));
        run(&mut socket, &mut channel, kind);
        assert_eq!(channel.output, b"ab");
    }
}

#[test]
fn failed_final_writes_are_redacted_and_take_precedence_over_clean_eof() {
    for kind in [ErrorKind::BrokenPipe, ErrorKind::TimedOut, ErrorKind::UnexpectedEof] {
        let (mut socket, mut channel) = (Peer::default(), Peer::default());
        socket.reads.push_back(Ok(b"abcdef"));
        channel.writes.extend([Ok(2), Err(failure(kind))]);
        channel.reads.push_back(Ok(b""));
        run(&mut socket, &mut channel, kind);
        assert!(channel.writes.is_empty());
        assert_eq!(channel.output, b"ab");
    }
}

#[test]
fn final_write_is_bounded_by_the_partial_block_even_after_eof() {
    let block = [0xa5; BLOCK];
    for n in [BLOCK - 1, BLOCK, usize::MAX] {
        let (mut socket, mut channel) = (Peer::default(), Peer::default());
        socket.reads.push_back(Ok(&block));
        channel.writes.extend([Ok(1), Ok(n)]);
        channel.reads.push_back(Ok(b""));
        if n == BLOCK - 1 {
            run(&mut socket, &mut channel, ErrorKind::UnexpectedEof);
            assert!(channel.output == block);
        } else {
            run(&mut socket, &mut channel, ErrorKind::InvalidData);
            assert_eq!(channel.output, [0xa5]);
        }
    }
}

#[test]
fn cancellation_during_a_stalled_write_does_not_retry_the_suffix() {
    for during_drain in [false, true] {
        let stop = AtomicBool::new(false);
        let (mut socket, mut channel) = (Peer::default(), Peer::default());
        socket.reads.push_back(Ok(b"end"));
        if during_drain {
            channel.reads.push_back(Ok(b""));
            channel.writes.push_back(Ok(1));
        }
        channel.writes.push_back(Ok(0));
        channel.stop_on_last_write = Some(&stop);
        bridge::relay(&mut socket, &mut channel, &stop).unwrap();
        assert_eq!(channel.output, &b"end"[..usize::from(during_drain)]);
        assert!(channel.writes.is_empty());
    }
}

#[test]
fn permanently_blocked_final_write_times_out_without_replaying_the_prefix() {
    let (mut socket, mut channel) = (Peer::default(), Peer::default());
    socket.reads.push_back(Ok(b"end"));
    channel.reads.push_back(Ok(b""));
    channel.writes.push_back(Ok(1));
    // More idle retries than fit in the drain deadline. A missing deadline
    // would eventually hit the default successful write and fail the test.
    channel.writes.extend((0..512).map(|_| Ok(0)));
    run(&mut socket, &mut channel, ErrorKind::TimedOut);
    assert_eq!(channel.output, b"e");
}

#[test]
fn stalled_directions_resume_independently_across_the_block_boundary() {
    let (mut socket, mut channel) = (Peer::default(), Peer::default());
    let block = [0x81; BLOCK];
    socket.reads.push_back(Ok(&block));
    socket.reads.push_back(Ok(b"x"));
    socket.reads.push_back(Ok(b""));
    channel.reads.push_back(Ok(b"back"));
    channel.reads.push_back(Ok(b"back"));
    channel.writes.extend([Ok(BLOCK - 1), Err(failure(ErrorKind::Interrupted)), Ok(1), Ok(1)]);
    socket.writes.extend([Ok(0), Ok(2), Ok(2), Err(failure(ErrorKind::WouldBlock)), Ok(4)]);
    run(&mut socket, &mut channel, ErrorKind::UnexpectedEof);
    assert_eq!(channel.output.len(), BLOCK + 1);
    assert!(channel.output[..BLOCK] == block);
    assert_eq!(channel.output[BLOCK], b'x');
    assert_eq!(socket.output, b"backback");
}

#[test]
fn explicit_write_truncation_does_not_flush_the_other_direction() {
    let (mut socket, mut channel) = (Peer::default(), Peer::default());
    socket.reads.push_back(Ok(b"outbound"));
    channel.reads.push_back(Ok(b"inbound"));
    channel.writes.push_back(Ok(1));
    socket.writes.push_back(Err(failure(ErrorKind::UnexpectedEof)));
    run(&mut socket, &mut channel, ErrorKind::UnexpectedEof);
    assert!(socket.output.is_empty());
    assert_eq!(channel.output, b"o");
}

// Preserve duplicate keys, escapes and numeric spelling until Profile decodes them.
fn decode(fields: &str) -> serde_json::Result<Profile> {
    serde_json::from_str(&format!(
        r#"{{"id":"hop","name":"下一跳","username":"demo","auth":"key",{fields}}}"#
    ))
}

fn reject(dest: &Profile) {
    let error = bridge::open_channel::<()>(dest, |_, _| panic!("unexpected open")).unwrap_err();
    assert_eq!(error, "请填写主机名或 IP 地址和有效端口 (1–65535)");
}

#[test]
fn repeated_endpoint_keys_are_rejected_even_when_escaped_or_identical() {
    let fields = r#""host":"hop.invalid","port":22"#;
    assert!(decode(fields).is_ok());
    for extra in [
        r#""host":"hop.invalid""#, r#""\u0068ost":"other.invalid""#,
        r#""port":22"#, r#""po\u0072t":65535"#,
    ] {
        assert!(decode(&format!("{fields},{extra}")).is_err());
    }
}

#[test]
fn raw_port_numbers_cannot_wrap_round_or_saturate_into_a_valid_destination() {
    let dest = |n: &str| decode(&format!(r#""host":"hop.invalid","port":{n}"#));
    for n in [
        "-65535", "-18446744073709551616", "65536", "18446744073709551616",
        "65535.00000000000001", "1e999", "22e", "22e-", &"9".repeat(4096),
    ] {
        assert!(dest(n).is_err());
    }
    bridge::open_channel(&dest("65535").unwrap(), |host, port| {
        assert_eq!((host, port), ("hop.invalid", u16::MAX));
        Ok(())
    }).unwrap();
}

#[test]
fn escaped_controls_and_unicode_are_rejected_only_at_the_address_boundary() {
    for escape in [
        r"\u001b", r"\u007f", r"\u009b", r"\u200d", r"\u2028", r"\u202e",
        r"\u2067", r"\ufeff", r"\uff0e", r"\ud83d\udd12",
    ] {
        let fields = format!(r#""host":"hop{escape}name.invalid","port":22"#);
        reject(&decode(&fields).unwrap());
    }
    for incomplete in [r"\ud83d", r"\udd12", r"\u00"] {
        let fields = format!(r#""host":"hop{incomplete}","port":22"#);
        assert!(decode(&fields).is_err());
    }
}

#[test]
fn escaped_labels_count_decoded_bytes_without_truncating_an_overlong_tail() {
    let label = r"\u0041".repeat(63);
    let suffix = r"\u0062".repeat(61);
    let raw = format!("{label}.{label}.{label}.{suffix}");
    let dest = |host: &str| decode(&format!(r#""host":"{host}","port":22"#)).unwrap();
    let expected = ["A".repeat(63), "A".repeat(63), "A".repeat(63), "b".repeat(61)].join(".");
    assert_eq!(expected.len(), 253);
    bridge::open_channel(&dest(&raw), |host, _| {
        assert_eq!(host, expected);
        Ok(())
    }).unwrap();
    reject(&dest(&format!(r"{raw}\u0062")));
    reject(&dest(&format!(r"{label}\u0041.x")));
    reject(&dest(&format!("{raw}{}", r"\u0062".repeat(32 * 1024))));
}

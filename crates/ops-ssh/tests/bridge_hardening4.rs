//! Check every read and the entire slice offered on every write, including retries.
use ops_ssh::{Profile, Result};
use std::{
    io::{self, ErrorKind, Read, Write},
    sync::atomic::{AtomicBool, Ordering},
};

#[allow(dead_code)]
#[path = "../src/bridge.rs"]
mod bridge;

const BLOCK: usize = 16 * 1024;

#[derive(Clone, Copy)]
enum Action<'a> {
    Data(&'a [u8]),
    CancelRead(&'a [u8]),
    BadCount(usize),
    ReadError(ErrorKind),
    Send(&'a [u8], usize),
    WriteError(&'a [u8], ErrorKind),
}
use Action::*;

struct Peer<'a> {
    actions: std::slice::Iter<'a, Action<'a>>,
    stop: &'a AtomicBool,
}

fn diagnostic(kind: ErrorKind) -> io::Error {
    io::Error::new(kind, "fixture\0\r\n\u{2067}截断")
}

impl Read for Peer<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let bytes = match self.actions.next().copied() {
            Some(Data(bytes)) => bytes,
            Some(CancelRead(bytes)) => {
                self.stop.store(true, Ordering::Relaxed);
                bytes
            }
            Some(BadCount(n)) => return Ok(n),
            Some(ReadError(kind)) => return Err(diagnostic(kind)),
            _ => panic!("unexpected read"),
        };
        buf[..bytes.len()].copy_from_slice(bytes);
        Ok(bytes.len())
    }
}

impl Write for Peer<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let (expected, result) = match self.actions.next().copied() {
            Some(Send(expected, n)) => (expected, Ok(n)),
            Some(WriteError(expected, kind)) => (expected, Err(diagnostic(kind))),
            _ => panic!("unexpected write"),
        };
        assert!(!bytes.is_empty() && bytes == expected);
        result
    }

    fn flush(&mut self) -> io::Result<()> { unreachable!() }
}

fn check(socket: &[Action<'_>], channel: &[Action<'_>], error: Option<ErrorKind>) {
    let stop = AtomicBool::new(false);
    let mut socket = Peer { actions: socket.iter(), stop: &stop };
    let mut channel = Peer { actions: channel.iter(), stop: &stop };
    let result = bridge::relay(&mut socket, &mut channel, &stop);
    if let Some(kind) = error {
        let err = result.unwrap_err();
        assert_eq!(err.kind(), kind);
        assert!(err.get_ref().is_none());
    } else {
        result.unwrap();
        assert!(stop.load(Ordering::Relaxed));
    }
    assert_eq!(socket.actions.len(), 0);
    assert_eq!(channel.actions.len(), 0);
}

#[test]
fn cancelled_socket_read_does_not_start_a_write_even_for_a_full_block() {
    let block = [0xa5; BLOCK];
    check(&[CancelRead(&block)], &[], None);
}

#[test]
fn cancelled_channel_read_neither_writes_nor_retries_the_outbound_suffix() {
    check(
        &[Data(b"abc")],
        &[Send(b"abc", 1), CancelRead(b"\xf0\x9f")],
        None,
    );
}

#[test]
fn cancellation_on_the_next_block_keeps_only_the_completed_prefix() {
    let block = [0x81; BLOCK];
    check(
        &[Data(&block), CancelRead(b"!")],
        &[Send(&block, BLOCK), ReadError(ErrorKind::WouldBlock)],
        None,
    );
}

#[test]
fn cancellation_at_zero_read_suppresses_the_drain() {
    check(
        &[Data(b"abc")],
        &[WriteError(b"abc", ErrorKind::WouldBlock), CancelRead(b"")],
        None,
    );
}

#[test]
fn empty_channel_after_both_readers_stall_produces_no_output() {
    check(
        &[ReadError(ErrorKind::Interrupted), ReadError(ErrorKind::WouldBlock)],
        &[ReadError(ErrorKind::WouldBlock), Data(b"")],
        Some(ErrorKind::UnexpectedEof),
    );
}

#[test]
fn socket_truncation_after_a_complete_block_aborts_the_reverse_short_write() {
    let block = [0xa5; BLOCK];
    let reply = b"\x1b[0m\xf0\x9f";
    check(
        &[Data(&block), Send(reply, 4), ReadError(ErrorKind::UnexpectedEof)],
        &[Send(&block, BLOCK), Data(reply)],
        Some(ErrorKind::UnexpectedEof),
    );
}

#[test]
fn impossible_reads_abort_without_draining_a_stalled_peer_in_either_direction() {
    for count in [BLOCK + 1, (-2isize) as usize, usize::MAX] {
        check(
            &[Data(b"x")],
            &[Send(b"x", 0), BadCount(count)],
            Some(ErrorKind::InvalidData),
        );
        check(
            &[ReadError(ErrorKind::WouldBlock), Send(b"x", 0), BadCount(count)],
            &[Data(b"x")],
            Some(ErrorKind::InvalidData),
        );
    }
}

#[test]
fn inbound_drain_checks_the_entire_unwritten_block_after_retry() {
    let block = [0x9b; BLOCK];
    for count in [BLOCK, BLOCK + 1, (-2isize) as usize] {
        let expected = if count == BLOCK { ErrorKind::UnexpectedEof } else { ErrorKind::InvalidData };
        check(
            &[
                ReadError(ErrorKind::WouldBlock),
                Send(&block, 0),
                Data(b""),
                WriteError(&block, ErrorKind::Interrupted),
                Send(&block, count),
            ],
            &[Data(&block)],
            Some(expected),
        );
    }
}

#[test]
fn repeated_records_split_in_both_directions_retry_the_exact_binary_suffix() {
    let mut block = [b'x'; BLOCK];
    block[BLOCK - 2..].copy_from_slice(b"\xf0\x9f");
    let mut tail = vec![0xa7, 0xad];
    tail.extend_from_slice("行\0\u{85}\u{2029}\u{2069}e\u{301}".repeat(2).as_bytes());
    tail.extend_from_slice(b"\xff\xf0");
    let reply = "回\u{1b}\r\n回\u{1b}\r\n".as_bytes();
    check(
        &[
            Data(&block),
            Send(reply, 1),
            WriteError(&reply[1..], ErrorKind::WouldBlock),
            Data(&tail),
            Send(&reply[1..], reply.len() - 1),
            Send(reply, reply.len()),
            Data(b""),
        ],
        &[
            Send(&block, BLOCK - 1),
            Data(reply),
            Send(&block[BLOCK - 1..], 1),
            Send(&tail, 1),
            Send(&tail[1..], tail.len() - 1),
            Data(reply),
        ],
        Some(ErrorKind::UnexpectedEof),
    );
}

fn destination(host: &str) -> Profile {
    serde_json::from_value(serde_json::json!({
        "id": "next", "name": "下一跳", "username": "demo", "auth": "key",
        "host": host, "port": 65535
    })).unwrap()
}

fn reject(host: &str) {
    let error = bridge::open_channel::<()>(&destination(host), |_, _| panic!("unexpected open"))
        .unwrap_err();
    assert_eq!(error, "请填写主机名或 IP 地址和有效端口 (1–65535)");
}

#[test]
fn ipv6_group_and_embedded_octet_limits_do_not_wrap_or_normalize() {
    for host in [
        "2001:0dB8:FFFF:FFFF:FFFF:FFFF:FFFF:FFFF",
        "2001:0dB8:FFFF:FFFF:FFFF:FFFF:255.255.255.255",
    ] {
        bridge::open_channel(&destination(host), |actual, port| {
            assert_eq!((actual, port), (host, u16::MAX));
            Ok(())
        }).unwrap();
    }
    for host in [
        "2001:db8::10000", "2001:db8::-1", "2001:db8::00000",
        "2001:db8:1:1:1:1:1:1:1", "2001::db8::1",
        "::ffff:192.0.2.256", "::ffff:192.0.2.-1", "::ffff:192.0.2.",
        "::ffff:192.0.2.18446744073709551616",
    ] {
        reject(host);
    }
}

#[test]
fn ipv6_rejects_hidden_separators_and_overlong_suffixes_before_open() {
    for separator in ["\0", "\r\n", "\u{85}", "\u{200f}", "\u{2060}", "："] {
        reject(&format!("2001:db8:{separator}:1"));
    }
    for suffix in ["%eth0", "/64", ":22:22:22:22:22:22", &":1".repeat(32 * 1024)] {
        reject(&format!("2001:db8::1{suffix}"));
    }
}

//! Only the prefix reported by a successful read belongs to the SSH stream.
use ops_ssh::{Profile, Result};
use std::{
    io::{self, ErrorKind, Read, Write},
    sync::atomic::AtomicBool,
};

#[allow(dead_code)]
#[path = "../src/bridge.rs"]
mod bridge;
use bridge::{progress, Pending};

const BLOCK: usize = 16 * 1024;

fn scratch() -> Vec<u8> {
    let mut bytes = ["fixture-", "password=", "假数据", "\0\r\n\u{1b}\u{202e}"].concat().into_bytes();
    bytes.resize(BLOCK - 2, 0xff);
    bytes.extend_from_slice(b"\xf0\x9f");
    bytes
}

// An adapter may use the slice as scratch space before deciding what to return.
struct Dirty<'a>(&'a [u8], std::result::Result<usize, ErrorKind>);

impl Read for Dirty<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        buf.copy_from_slice(self.0);
        self.1.map_err(|kind| {
            io::Error::new(kind, ["fixture-", "password=", "假诊断\r\n\u{1b}"].concat())
        })
    }
}

struct Inspect;

impl Read for Inspect {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        assert_eq!(buf.len(), BLOCK);
        assert!(buf.iter().all(|&b| b == 0), "unreported scratch bytes visible on refill");
        Ok(0)
    }
}

fn check_refill(pending: &mut Pending) {
    let err = pending.step(&mut Inspect, &mut io::sink()).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::UnexpectedEof);
}

#[test]
fn retryable_reads_discard_scratch_before_retry() {
    let block = scratch();
    let mut pending = Pending::new();
    let mut output = Vec::new();
    for kind in [ErrorKind::WouldBlock, ErrorKind::Interrupted] {
        let mut from = Dirty(&block, Err(kind));
        assert!(!progress(pending.step(&mut from, &mut output)).unwrap());
        assert!(output.is_empty());
        check_refill(&mut pending);
    }
}

#[test]
fn zero_read_discards_scratch_without_writing() {
    let mut pending = Pending::new();
    let mut output = Vec::new();
    let err = pending.step(&mut Dirty(&scratch(), Ok(0)), &mut output).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::UnexpectedEof);
    assert!(output.is_empty());
    check_refill(&mut pending);
}

#[test]
fn truncated_and_failed_reads_discard_both_scratch_and_diagnostics() {
    let block = scratch();
    for kind in [ErrorKind::UnexpectedEof, ErrorKind::ConnectionReset, ErrorKind::InvalidData] {
        let mut pending = Pending::new();
        let mut output = Vec::new();
        let err = pending.step(&mut Dirty(&block, Err(kind)), &mut output).unwrap_err();
        assert_eq!(err.kind(), kind);
        assert!(err.get_ref().is_none() && err.raw_os_error().is_none());
        assert!(err.to_string() == io::Error::from(kind).to_string());
        assert!(output.is_empty());
        check_refill(&mut pending);
    }
}

#[test]
fn short_reads_discard_the_unreported_tail_even_after_repeated_records() {
    let block = scratch();
    for n in [1, BLOCK - 1, BLOCK] {
        let mut pending = Pending::new();
        let mut output = Vec::new();
        for _ in 0..2 {
            assert!(pending.step(&mut Dirty(&block, Ok(n)), &mut output).unwrap());
        }
        assert!(output == block[..n].repeat(2));
        check_refill(&mut pending);
    }
}

struct Miscount(usize);

impl Write for Miscount {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        assert_eq!(bytes.len(), 1);
        Ok(self.0)
    }

    fn flush(&mut self) -> io::Result<()> { unreachable!() }
}

#[test]
fn a_write_cannot_claim_the_unreported_byte_after_a_short_read() {
    let block = scratch();
    for count in [2, BLOCK + 1, (-2isize) as usize, usize::MAX] {
        let mut pending = Pending::new();
        let mut prefix = vec![0; BLOCK - 2];
        let mut from = Dirty(&block, Ok(BLOCK - 1));
        assert!(pending.step(&mut from, &mut prefix.as_mut_slice()).unwrap());
        assert!(prefix == block[..BLOCK - 2]);
        let err = pending.step(&mut Inspect, &mut Miscount(count)).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidData);
        let mut suffix = Vec::new();
        assert!(pending.step(&mut Inspect, &mut suffix).unwrap());
        assert!(suffix == block[BLOCK - 2..BLOCK - 1]);
        check_refill(&mut pending);
    }
}

struct Peer<'a> {
    first: Dirty<'a>,
    marker: u8,
    reads: usize,
    output: Vec<u8>,
}

impl Read for Peer<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.reads += 1;
        match self.reads {
            1 => self.first.read(buf),
            2 => {
                // A broken second read fills one byte but claims the whole block.
                buf[0] = self.marker;
                Ok(BLOCK)
            }
            3 => Ok(0),
            _ => panic!("read after EOF"),
        }
    }
}

impl Write for Peer<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.output.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> { unreachable!() }
}

#[test]
fn both_directions_exclude_scratch_from_a_later_underfilled_block() {
    let block = scratch();
    let peer = |first, marker| Peer {
        first: Dirty(&block, first), marker, reads: 0, output: Vec::new(),
    };
    for first in [Err(ErrorKind::WouldBlock), Err(ErrorKind::Interrupted), Ok(1)] {
        let mut socket = peer(first, 0x80);
        let mut channel = peer(first, 0x81);
        let err = bridge::relay(&mut socket, &mut channel, &AtomicBool::new(false)).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::UnexpectedEof);
        assert_eq!((socket.reads, channel.reads), (3, 2));
        for (output, marker) in [(socket.output, channel.marker), (channel.output, socket.marker)] {
            let mut expected = block[..first.unwrap_or(0)].to_vec();
            expected.push(marker);
            expected.resize(expected.len() + BLOCK - 1, 0);
            assert!(output == expected, "scratch forwarded to the other peer");
        }
    }
}

fn destination(host: &str) -> Profile {
    serde_json::from_value(serde_json::json!({
        "id": "next", "name": "下一跳", "username": "demo", "auth": "key",
        "host": host, "port": 65535
    })).unwrap()
}

fn reject(host: &str) {
    let err = bridge::open_channel::<()>(&destination(host), |_, _| panic!("unexpected open"))
        .unwrap_err();
    assert!(err == "请填写主机名或 IP 地址和有效端口 (1–65535)");
}

#[test]
fn repeated_underscore_labels_allow_only_interior_hyphens_at_the_limit() {
    let label = format!("_{}_", "-".repeat(61));
    let tail = "_".repeat(61);
    let host = format!("{label}.{label}.{label}.{tail}");
    assert_eq!((label.len(), host.len()), (63, 253));
    bridge::open_channel(&destination(&host), |actual, port| {
        assert_eq!((actual, port), (host.as_str(), u16::MAX));
        Ok(())
    }).unwrap();
    reject(&format!("{host}_"));
    // Keep the total at 253, but move one byte into a full label.
    reject(&format!("{label}.{label}_.{label}.{}", &tail[1..]));
    for middle in ["", &format!("-{}", &label[1..]), &format!("{}-", &label[..62])] {
        reject(&format!("{label}.{middle}.{label}.{tail}"));
    }
}

#[test]
fn multibyte_suffixes_at_or_across_the_host_limit_never_reach_the_opener() {
    let label = "A".repeat(63);
    let prefix = format!("{label}.{label}.{label}.{}", "_".repeat(57));
    for suffix in ["\u{e0100}", "\u{e0001}", "\r\n\u{009b}", "🧭"] {
        let host = format!("{prefix}{suffix}");
        assert_eq!(host.len(), 253);
        reject(&host);
        reject(&format!("{prefix}_{suffix}"));
    }
    reject(&[&prefix, &"_".repeat(64 * 1024), "?password=", "fixture-", "marker"].concat());
}

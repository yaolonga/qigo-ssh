//! Exercise buffer reuse without inspecting process memory or opening a connection.
use ops_ssh::{Profile, Result};
use std::{
    io::{self, ErrorKind, Read, Write},
    sync::atomic::AtomicBool,
};

#[allow(dead_code)]
#[path = "../src/bridge.rs"]
mod bridge;
use bridge::Pending;

const BLOCK: usize = 16 * 1024;

// Read receives an initialized slice and can inspect it before filling it.
// Never include that slice in assertion output.
struct Fresh<R>(R);

impl<R: Read> Read for Fresh<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        assert_eq!(buf.len(), BLOCK);
        assert!(buf.iter().all(|&b| b == 0), "previous payload visible on refill");
        self.0.read(buf)
    }
}

fn record() -> Vec<u8> {
    let mut bytes = ["fixture-", "password=", "模拟", "\0\r\n\u{1b}\u{2066}"].concat().into_bytes();
    bytes.resize(BLOCK - 2, 0xfe);
    bytes.extend_from_slice(b"\xf0\x9f");
    bytes
}

#[test]
fn eof_reader_cannot_see_the_last_completed_chunk() {
    for n in [1, BLOCK - 1, BLOCK] {
        let mut pending = Pending::new();
        let data = record();
        let mut input = Fresh(&data[..n]);
        assert!(pending.step(&mut input, &mut io::sink()).unwrap());
        let err = pending.step(&mut input, &mut io::sink()).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::UnexpectedEof);
    }
}

#[test]
fn repeated_blocks_clear_only_after_the_exact_suffix_is_accepted() {
    let block = record();
    let data = [block.as_slice(), &block, &[0xa7, 0xad, 0xff]].concat();
    let mut input = Fresh(data.as_slice());
    let mut pending = Pending::new();
    let mut output = Vec::new();
    for _ in 0..2 {
        let mut prefix = [0; BLOCK - 1];
        assert!(pending.step(&mut input, &mut &mut prefix[..]).unwrap());
        output.extend_from_slice(&prefix);
        assert!(!pending.step(&mut input, &mut &mut [][..]).unwrap());
        assert!(pending.step(&mut input, &mut output).unwrap());
    }
    assert!(pending.step(&mut input, &mut output).unwrap());
    assert!(input.0.is_empty() && output == data);
}

struct Overreport<'a> {
    actual: &'a [u8],
    count: usize,
}

impl Read for Overreport<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        buf[..self.actual.len()].copy_from_slice(self.actual);
        Ok(self.count)
    }
}

#[test]
fn in_bounds_count_with_an_underfilled_tail_cannot_replay_the_previous_record() {
    let block = record();
    let mut pending = Pending::new();
    assert!(pending.step(&mut block.as_slice(), &mut io::sink()).unwrap());
    // The caller cannot detect this broken Read contract from the count alone.
    let mut faulty = Overreport { actual: b"!", count: BLOCK };
    let mut output = Vec::new();
    assert!(pending.step(&mut faulty, &mut output).unwrap());
    assert_eq!(output.len(), BLOCK);
    assert!(output[0] == b'!' && output[1..].iter().all(|&b| b == 0));
}

#[test]
fn rejected_read_cannot_leave_its_scratch_bytes_for_the_next_reader() {
    let block = record();
    for n in [BLOCK + 1, (-3isize) as usize, usize::MAX] {
        let mut pending = Pending::new();
        let mut output = Vec::new();
        let mut faulty = Overreport { actual: &block, count: n };
        let err = pending.step(&mut faulty, &mut output).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidData);
        assert!(output.is_empty());
        assert!(pending.step(&mut Fresh(&b"x"[..]), &mut output).unwrap());
        assert_eq!(output, b"x");
    }
}

struct Peer<'a> {
    input: Fresh<&'a [u8]>,
    output: Vec<u8>,
    failure: Option<ErrorKind>,
}

impl Read for Peer<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.input.read(buf)?;
        if n == 0 {
            if let Some(kind) = self.failure.take() {
                return Err(io::Error::new(kind, ["fixture-", "password=", "假诊断\r\n"].concat()));
            }
        }
        Ok(n)
    }
}

impl Write for Peer<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.output.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> { unreachable!() }
}

#[test]
fn relay_refills_both_directions_before_a_redacted_terminal_error() {
    let block = record();
    let data = [block.as_slice(), b"!"].concat();
    for kind in [ErrorKind::UnexpectedEof, ErrorKind::ConnectionReset] {
        let mut socket = Peer { input: Fresh(&data), output: vec![], failure: None };
        let mut channel = Peer { input: Fresh(&block), output: vec![], failure: Some(kind) };
        let err = bridge::relay(&mut socket, &mut channel, &AtomicBool::new(false)).unwrap_err();
        assert_eq!(err.kind(), kind);
        assert!(err.get_ref().is_none() && err.raw_os_error().is_none());
        assert_eq!(err.to_string(), io::Error::from(kind).to_string());
        assert!(channel.failure.is_none());
        assert!(socket.output == block && channel.output == data);
    }
}

const INVALID: &str = "请填写主机名或 IP 地址和有效端口 (1–65535)";

fn open(host: &str) -> Result<()> {
    let dest: Profile = serde_json::from_value(serde_json::json!({
        "id": "fixture", "name": "下一跳", "username": "demo", "auth": "key",
        "host": host, "port": 1
    })).unwrap();
    bridge::open_channel(&dest, |actual, port| {
        assert_eq!((actual, port), (host, 1));
        Ok(())
    })
}

#[test]
fn repeated_numeric_labels_follow_dns_length_rules_without_integer_conversion() {
    let label = "9".repeat(63);
    let max = format!("{label}.{label}.{label}.{}", "0".repeat(61));
    assert_eq!(max.len(), 253);
    for host in [&max[..], "000.000.000.000", "18446744073709551616.18446744073709551616"] {
        open(host).unwrap();
    }
    for host in [format!("{max}0"), format!("{label}0.1"), "9".repeat(64 * 1024)] {
        assert_eq!(open(&host).unwrap_err(), INVALID);
    }
}

#[test]
fn numeric_labels_do_not_fold_unicode_separators_digits_or_signs() {
    for label in ["-1", "+1", "1-", "１", "١", "1\u{034f}", "1\u{000b}", "1\u{009f}"] {
        assert_eq!(open(&format!("1.{label}.1")).unwrap_err(), INVALID);
    }
    for separator in ["。", "｡", "﹒", "\u{2024}"] {
        assert_eq!(open(&format!("1{separator}1")).unwrap_err(), INVALID);
    }
}

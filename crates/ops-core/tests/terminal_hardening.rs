//! Public terminal API exercised with in-memory queues and scripted byte streams.
use ops_core::terminal::{broadcast_input, pump, Input};
use std::{
    cell::Cell,
    io::{self, ErrorKind, Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
};

fn broadcast(line: &str, enter: bool) -> ops_core::Result<Input> {
    let mut data = line.to_owned();
    if enter {
        data.push('\r');
    }
    broadcast_input(data, enter)
}

#[test]
fn broadcasts_preserve_unicode_and_count_bytes_before_the_optional_cr() {
    for tail in ["中", "é", "e\u{301}", "🚀", "👩\u{200d}💻", " 🇨🇳  "] {
        for len in [4095, 4096, 4097] {
            let line = format!(" {}{tail}", "x".repeat(len - tail.len() - 1));
            assert_eq!(line.len(), len);
            for enter in [false, true] {
                let result = broadcast(&line, enter);
                if len > 4096 {
                    assert_eq!(result.err().unwrap(), "广播命令不能超过 4096 个 UTF-8 字节");
                } else {
                    let Input::Text(bytes) = result.unwrap() else {
                        panic!("expected text")
                    };
                    let expected = if enter { format!("{line}\r") } else { line.clone() };
                    assert_eq!(bytes, expected.as_bytes());
                }
            }
        }
    }
}

#[test]
fn empty_and_unicode_blank_commands_are_rejected_in_both_modes() {
    for enter in [false, true] {
        for line in ["", " ", "\u{feff}", "\u{a0}\u{2003}\u{feff}\u{3000}", &" ".repeat(4096)] {
            assert_eq!(broadcast(line, enter).err().unwrap(), "广播命令不能为空");
        }
        assert_eq!(
            broadcast(&" ".repeat(4097), enter).err().unwrap(),
            "广播命令不能超过 4096 个 UTF-8 字节"
        );
    }
}

#[test]
fn broadcasts_reject_embedded_controls_separators_and_bidi_controls_without_echo() {
    let forbidden = ('\0'..='\u{1f}')
        .chain('\u{7f}'..='\u{9f}')
        .chain(['\u{2028}', '\u{2029}', '\u{061c}', '\u{200e}', '\u{200f}'])
        .chain('\u{202a}'..='\u{202e}')
        .chain('\u{2066}'..='\u{2069}');
    for ch in forbidden {
        for enter in [false, true] {
            let result = broadcast(&format!("fixture{ch}尾"), enter);
            assert_eq!(
                result.err().unwrap(),
                "广播命令不能包含换行、控制字符或双向文本控制符",
                "U+{:04X}, enter={enter}",
                ch as u32
            );
        }
    }
}

#[test]
fn a_requested_cr_is_required_and_cannot_hide_another_line_ending() {
    for data in ["", "line", "line\n", "line\r\n", "line\r "] {
        let error = broadcast_input(data.into(), true).err().unwrap();
        assert_eq!(error, "广播回车选项与输入不一致");
    }
    for line in ["line\r", "line\n", "line\r\n", "line\rnext"] {
        for enter in [false, true] {
            assert!(broadcast(line, enter).is_err());
        }
    }
}

struct Duplex<R, W>(R, W);

impl<R: FnMut(&mut [u8]) -> io::Result<usize>, W> Read for Duplex<R, W> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        (self.0)(buf)
    }
}

impl<R, W: FnMut(&[u8]) -> io::Result<usize>> Write for Duplex<R, W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        (self.1)(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        panic!("unexpected flush")
    }
}

fn duplex(
    read: impl FnMut(&mut [u8]) -> io::Result<usize>,
    write: impl FnMut(&[u8]) -> io::Result<usize>,
) -> impl Read + Write {
    Duplex(read, write)
}

// Disconnect after enqueueing so the pump exits when it drains the last entry.
fn queued(inputs: impl IntoIterator<Item = Input>) -> mpsc::Receiver<Input> {
    let (tx, rx) = mpsc::channel();
    for input in inputs {
        tx.send(input).unwrap();
    }
    rx
}

fn tick(buf: &mut [u8]) -> io::Result<usize> {
    buf[0] = b'.';
    Ok(1)
}

fn no_resize<T>(_: &mut T, _: u32, _: u32) -> ops_core::Result<bool> {
    panic!("unexpected resize")
}

fn no_write(_: &[u8]) -> io::Result<usize> {
    panic!("unexpected write")
}

#[test]
fn a_disconnected_empty_queue_does_not_touch_the_transport() {
    pump(
        &mut duplex(|_| panic!("unexpected read"), no_write),
        queued([]),
        &AtomicBool::new(false),
        no_resize,
        |_| panic!("unexpected output"),
    )
    .unwrap();
}

#[test]
fn resizes_saturate_each_axis_at_the_desktop_limits() {
    let cols = [
        (0, 2), (1, 2), (2, 2), (80, 80), (1000, 1000), (1001, 1000), (u32::MAX, 1000),
    ];
    let rows = [(0, 1), (1, 1), (24, 24), (500, 500), (501, 500), (u32::MAX, 500)];
    let mut inputs = Vec::new();
    let mut expected = Vec::new();
    for (c, width) in cols {
        for (r, height) in rows {
            inputs.push(Input::Resize(c, r));
            expected.push((width, height));
        }
    }
    let mut sizes = Vec::new();
    pump(
        &mut duplex(tick, no_write),
        queued(inputs),
        &AtomicBool::new(false),
        |_, c, r| {
            sizes.push((c, r));
            Ok(true)
        },
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(sizes, expected);
}

#[test]
fn blocked_resizes_keep_the_same_bounds_and_queue_position_while_output_flows() {
    let rx = queued([
        Input::Text(vec![3]),
        Input::Resize(0, u32::MAX),
        broadcast("中", true).unwrap(),
    ]);
    let outputs = Cell::new(0);
    let mut sizes = Vec::new();
    let mut writes = Vec::new();
    pump(
        &mut duplex(tick, |bytes| {
            writes.push((outputs.get(), bytes.to_vec()));
            Ok(bytes.len())
        }),
        rx,
        &AtomicBool::new(false),
        |_, c, r| {
            sizes.push((outputs.get(), c, r));
            assert!(sizes.len() <= 3);
            Ok(sizes.len() == 3)
        },
        |_| {
            outputs.set(outputs.get() + 1);
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(sizes, [(1, 2, 500), (2, 2, 500), (3, 2, 500)]);
    assert_eq!(writes, [(0, vec![3]), (4, "中\r".as_bytes().to_vec())]);
}

#[test]
fn empty_inputs_skip_writes_and_raw_input_survives_short_writes_and_retries() {
    // Includes every byte value, control keys and invalid UTF-8 at the desktop input limit.
    let raw: Vec<u8> = (0..=u8::MAX).cycle().take(64 * 1024).collect();
    let rx = queued([
        Input::Text(Vec::new()),
        Input::Text(raw.clone()),
        Input::Text(Vec::new()),
        Input::Text(vec![13]),
    ]);
    let mut written = Vec::new();
    let mut calls = 0;
    let mut blocked = None;
    pump(
        &mut duplex(tick, |bytes| {
            assert!(!bytes.is_empty());
            calls += 1;
            if calls == 2 {
                blocked = Some((bytes.as_ptr(), bytes.len()));
                return Err(ErrorKind::WouldBlock.into());
            }
            if calls == 3 || calls == 4 {
                assert_eq!(blocked, Some((bytes.as_ptr(), bytes.len())));
            }
            if calls == 3 {
                return Err(ErrorKind::Interrupted.into());
            }
            let n = bytes.len().min(4093);
            written.extend_from_slice(&bytes[..n]);
            Ok(n)
        }),
        rx,
        &AtomicBool::new(false),
        no_resize,
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(written.strip_suffix(&[13]), Some(raw.as_slice()));
}

#[test]
fn output_preserves_split_unicode_controls_and_a_truncated_utf8_tail_through_eof() {
    let mut source = vec![b'x'; 16 * 1024 - 1];
    source.extend_from_slice("🚀e\u{301}中".as_bytes());
    source.extend_from_slice(b"\0\x1b[0m\r\n\xff\xf0\x9f");
    let mut unread = source.as_slice();
    let mut calls = 0;
    let mut received = Vec::new();
    let (_tx, rx) = mpsc::channel();
    pump(
        &mut duplex(
            |buf| {
                calls += 1;
                match calls {
                    1 => Err(ErrorKind::Interrupted.into()),
                    3 => Err(ErrorKind::WouldBlock.into()),
                    _ => unread.read(buf),
                }
            },
            no_write,
        ),
        rx,
        &AtomicBool::new(false),
        no_resize,
        |chunk| {
            assert!(!chunk.is_empty());
            received.extend_from_slice(chunk);
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(calls, 5);
    assert_eq!(received, source);
}

#[test]
fn every_byte_split_preserves_combining_characters_and_the_final_cr() {
    let text = "中e\u{301}👩\u{200d}💻\r";
    let bytes = text.as_bytes();
    for split in 1..bytes.len() {
        let mut chunks = [&bytes[..split], &bytes[split..]].into_iter();
        let mut written = Vec::new();
        let mut received = Vec::new();
        pump(
            &mut duplex(
                |buf| chunks.next().unwrap().read(buf),
                |buf| {
                    let n = if written.is_empty() { split } else { buf.len() };
                    written.extend_from_slice(&buf[..n]);
                    Ok(n)
                },
            ),
            queued([broadcast_input(text.into(), true).unwrap()]),
            &AtomicBool::new(false),
            no_resize,
            |chunk| {
                received.extend_from_slice(chunk);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(written, bytes, "write split at {split}");
        assert_eq!(received, bytes, "read split at {split}");
    }
}

#[test]
fn invalid_read_count_never_reaches_output() {
    for count in [16 * 1024 + 1, usize::MAX] {
        let (_tx, rx) = mpsc::channel();
        let result = pump(
            &mut duplex(|_| Ok(count), no_write),
            rx,
            &AtomicBool::new(false),
            no_resize,
            |_| panic!("invalid read must not reach output"),
        );
        assert_eq!(result.unwrap_err(), "终端连接中断");
    }
}

fn check_invalid_write_count(count: usize) {
    let mut writes = [1, count].into_iter();
    let mut reads = [1, 0].into_iter();
    let result = pump(
        &mut duplex(
            |_| Ok(reads.next().unwrap()),
            |_| Ok(writes.next().unwrap()),
        ),
        queued([Input::Text(vec![1, 2]), Input::Resize(80, 24)]),
        &AtomicBool::new(false),
        |_, _, _| panic!("must not skip ahead"),
        |_| Ok(()),
    );
    assert_eq!(result.unwrap_err(), "终端输入失败");
}

#[test]
fn write_count_is_bounded_by_the_unwritten_suffix() {
    check_invalid_write_count(2);
}

#[test]
fn impossible_write_count_after_a_short_write_cannot_wrap_the_offset() {
    check_invalid_write_count(usize::MAX);
}

#[test]
fn eof_during_an_unfinished_write_reports_truncation_and_stops_the_queue() {
    for first in [Ok(1), Err(ErrorKind::WouldBlock.into())] {
        let mut first = Some(first);
        let result = pump(
            &mut duplex(|_| Ok(0), |_| first.take().unwrap()),
            queued([Input::Text("中".as_bytes().to_vec()), Input::Resize(80, 24)]),
            &AtomicBool::new(false),
            |_, _, _| panic!("unexpected resize after EOF"),
            |_| panic!("unexpected output at EOF"),
        );
        assert_eq!(result.unwrap_err(), "终端输入通道已关闭");
        assert!(first.is_none());
    }
}

#[test]
fn eof_after_a_complete_write_is_clean_and_does_not_drain_following_input() {
    let mut written = Vec::new();
    pump(
        &mut duplex(
            |_| Ok(0),
            |bytes| {
                written.extend_from_slice(bytes);
                Ok(bytes.len())
            },
        ),
        queued([Input::Text(vec![4]), Input::Text(vec![5])]),
        &AtomicBool::new(false),
        no_resize,
        |_| panic!("unexpected output at EOF"),
    )
    .unwrap();
    assert_eq!(written, [4]);
}

#[test]
fn cancellation_after_a_short_write_stops_before_retry_or_resize() {
    let cancelled = AtomicBool::new(false);
    let mut writes = 0;
    pump(
        &mut duplex(tick, |_| {
            writes += 1;
            assert_eq!(writes, 1);
            Ok(1)
        }),
        queued([Input::Text(vec![1, 2]), Input::Resize(80, 24)]),
        &cancelled,
        |_, _, _| panic!("unexpected resize after cancellation"),
        |_| {
            cancelled.store(true, Ordering::Relaxed);
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(writes, 1);
}

#[test]
fn cancellation_during_read_takes_precedence_over_eof_with_pending_input() {
    let cancelled = AtomicBool::new(false);
    pump(
        &mut duplex(
            |_| {
                cancelled.store(true, Ordering::Relaxed);
                Ok(0)
            },
            |_| Ok(1),
        ),
        queued([Input::Text(vec![1, 2])]),
        &cancelled,
        no_resize,
        |_| panic!("unexpected output"),
    )
    .unwrap();
    assert!(cancelled.load(Ordering::Relaxed));
}

#[test]
fn zero_writes_and_fatal_io_errors_are_distinct_and_do_not_leak_details() {
    for (outcome, expected) in [
        (Ok(0), "终端输入通道已关闭"),
        (Err(io::Error::new(ErrorKind::BrokenPipe, "fixture")), "终端输入失败"),
    ] {
        let mut outcome = Some(outcome);
        let result = pump(
            &mut duplex(|_| panic!("unexpected read"), |_| outcome.take().unwrap()),
            queued([Input::Text(vec![1])]),
            &AtomicBool::new(false),
            no_resize,
            |_| panic!("unexpected output"),
        );
        assert_eq!(result.unwrap_err(), expected);
    }
    let (_tx, rx) = mpsc::channel();
    let result = pump(
        &mut duplex(
            |_| Err(io::Error::new(ErrorKind::ConnectionReset, "fixture")),
            no_write,
        ),
        rx,
        &AtomicBool::new(false),
        no_resize,
        |_| panic!("unexpected output"),
    );
    assert_eq!(result.unwrap_err(), "终端连接中断");
}

#[test]
fn callback_failures_stop_before_the_next_input() {
    for fail_resize in [true, false] {
        let result = pump(
            &mut duplex(
                |buf| {
                    assert!(!fail_resize);
                    tick(buf)
                },
                |_| panic!("unexpected write after callback failure"),
            ),
            queued([Input::Resize(80, 24), Input::Text(vec![1])]),
            &AtomicBool::new(false),
            |_, _, _| if fail_resize { Err("resize".into()) } else { Ok(true) },
            |_| Err("output".into()),
        );
        assert_eq!(result.unwrap_err(), if fail_resize { "resize" } else { "output" });
    }
}

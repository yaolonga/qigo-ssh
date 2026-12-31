//! Nonblocking PTY pump, independent of the ssh2 transport.
use crate::Result;
use std::{
    io::{ErrorKind, Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, TryRecvError},
    },
    thread,
    time::Duration,
};

const INPUT_CLOSED: &str = "终端输入通道已关闭";

pub enum Input {
    /// Raw PTY bytes, including control keys and fragments of UTF-8 sequences.
    Text(Vec<u8>),
    /// Columns and rows. The pump applies the desktop PTY bounds to both axes.
    Resize(u32, u32),
}

/// A confirmed broadcast is one input queue entry, including any requested CR.
/// The 4096-byte limit excludes that CR. Never truncate or normalize the line.
/// Keep ordinary interactive keystrokes (including control bytes) independent.
pub fn broadcast_input(data: String, enter: bool) -> Result<Input> {
    let line = if enter {
        data.strip_suffix('\r').ok_or("广播回车选项与输入不一致")?
    } else {
        &data
    };
    if line.len() > 4096 {
        return Err("广播命令不能超过 4096 个 UTF-8 字节".into());
    }
    if line.chars().all(|c| c.is_whitespace() || c == '\u{feff}') {
        return Err("广播命令不能为空".into());
    }
    if line.chars().any(|c| c.is_control() || matches!(c,
        '\u{2028}' | '\u{2029}' | '\u{061c}' | '\u{200e}' | '\u{200f}' |
        '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')) {
        return Err("广播命令不能包含换行、控制字符或双向文本控制符".into());
    }
    Ok(Input::Text(data.into_bytes()))
}

/// A pending write must retain its buffer and offset during a WouldBlock retry.
/// A resize returns false when the transport would block, true on success.
/// Output is a byte stream. A callback can receive part of a UTF-8 sequence.
/// EOF with an unfinished text write is an error unless the caller cancelled.
pub fn pump<T: Read + Write>(
    channel: &mut T,
    rx: Receiver<Input>,
    cancelled: &AtomicBool,
    mut resize: impl FnMut(&mut T, u32, u32) -> Result<bool>,
    mut output: impl FnMut(&[u8]) -> Result<()>,
) -> Result<()> {
    let mut buf = [0; 16 * 1024];
    let mut pending = None;
    let mut offset = 0;
    while !cancelled.load(Ordering::Relaxed) {
        let mut active = false;
        if pending.is_none() {
            match rx.try_recv() {
                Err(TryRecvError::Disconnected) => break,
                Err(TryRecvError::Empty) => {}
                Ok(input) => {
                    pending = Some(input);
                    offset = 0;
                }
            }
        }
        match pending.as_ref() {
            Some(&Input::Resize(c, r)) => {
                // Match the initial PTY and terminal_resize bounds in the desktop bridge.
                if resize(channel, c.clamp(2, 1000), r.clamp(1, 500))? {
                    pending = None;
                    active = true;
                }
            }
            Some(Input::Text(bytes)) if bytes.is_empty() => {
                pending = None;
                active = true;
            }
            Some(Input::Text(bytes)) => {
                let remaining = &bytes[offset..];
                match channel.write(remaining) {
                    Ok(0) => return Err(INPUT_CLOSED.into()),
                    // Check before adding so even a bogus usize::MAX cannot wrap the offset.
                    Ok(n) if n <= remaining.len() => {
                        offset += n;
                        if offset == bytes.len() {
                            pending = None;
                        }
                        active = true;
                    }
                    Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
                    _ => return Err("终端输入失败".into()),
                }
            }
            None => {}
        }
        match channel.read(&mut buf) {
            Ok(0) => {
                if matches!(pending, Some(Input::Text(_))) && !cancelled.load(Ordering::Relaxed) {
                    return Err(INPUT_CLOSED.into());
                }
                break;
            }
            Ok(n) if n <= buf.len() => {
                output(&buf[..n])?;
                active = true;
            }
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
            _ => return Err("终端连接中断".into()),
        }
        if !active { thread::sleep(Duration::from_millis(10)); }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io, sync::mpsc::channel};

    #[test]
    fn broadcast_preserves_spaces_and_allows_exactly_the_requested_return() {
        for enter in [false, true] {
            let text = format!(" {}{}{}", "测".repeat(1364), "   ", if enter { "\r" } else { "" });
            let Ok(Input::Text(bytes)) = broadcast_input(text.clone(), enter) else { panic!() };
            assert_eq!(bytes, text.as_bytes());
            assert!(broadcast_input(format!("x{text}"), enter).is_err());
        }
        for (data, enter) in [("id", true), ("id\r", false), ("id\r\r", true), ("\r", true)] {
            assert!(broadcast_input(data.into(), enter).is_err());
        }
    }

    #[test]
    fn broadcast_rejects_blank_multiline_and_control_input_without_echoing_it() {
        for data in ["", "  ", "\u{feff}", "a\nb", "a\rb", "a\t", "a\0", "a\u{1b}", "a\u{7f}",
                     "a\u{85}", "a\u{2028}", "a\u{2029}", "a\u{202e}", "a\u{2066}"] {
            for enter in [false, true] {
                let text = if enter { format!("{data}\r") } else { data.into() };
                let error = broadcast_input(text, enter).err().unwrap();
                assert!(error.starts_with("广播命令") && !error.contains('a'));
            }
        }
    }

    #[derive(Default)]
    struct Duplex {
        written: Vec<u8>,
        writes: usize,
        reads: usize,
    }
    impl Read for Duplex {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.reads += 1;
            if self.reads > 20 { return Ok(0); }
            if self.reads == 1 { return Err(ErrorKind::WouldBlock.into()); }
            buf[0] = 0xff;
            Ok(1)
        }
    }
    impl Write for Duplex {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.writes += 1;
            if self.writes == 2 { return Err(ErrorKind::WouldBlock.into()); }
            let len = bytes.len().min(2);
            self.written.extend_from_slice(&bytes[..len]);
            Ok(len)
        }
        fn flush(&mut self) -> io::Result<()> { Ok(()) }
    }

    #[test]
    fn partial_writes_and_resize_retries_preserve_order() {
        let (tx, rx) = channel();
        tx.send(Input::Text("你好".as_bytes().to_vec())).unwrap();
        tx.send(Input::Resize(120, 36)).unwrap();
        tx.send(Input::Text(vec![13])).unwrap();
        let mut io = Duplex::default();
        let mut tries = 0;
        let mut out = Vec::new();
        pump(&mut io, rx, &AtomicBool::new(false), |io, c, r| {
            assert_eq!(io.written, "你好".as_bytes());
            assert_eq!((c, r), (120, 36));
            tries += 1;
            Ok(tries == 2)
        }, |b| { out.extend_from_slice(b); Ok(()) }).unwrap();
        assert_eq!(tries, 2);
        assert_eq!(io.written, "你好\r".as_bytes());
        assert_eq!(out, vec![255; 19]);
    }

    #[test]
    fn cancel_even_with_queued_input() {
        let (tx, rx) = channel();
        tx.send(Input::Text(vec![1])).unwrap();
        let mut io = Duplex::default();
        pump(&mut io, rx, &AtomicBool::new(true), |_,_,_| Ok(true), |_| Ok(())).unwrap();
        assert!(io.written.is_empty());
        assert_eq!(io.reads, 0);
    }
}

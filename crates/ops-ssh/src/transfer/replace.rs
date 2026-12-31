//! ssh2 exposes only standard RENAME. On SFTP v3 its flags are not sent.
//! Negotiate the OpenSSH atomic replacement extension on a short-lived SFTP
//! channel of the same authenticated session. No shell command or delete.
use super::{Control, Remote, Result};
use ssh2::RenameFlags;
use std::{io::{ErrorKind, Read, Write}, path::Path};

const EXTENSION: &[u8] = b"posix-rename@openssh.com";
const INVALID: &str = "服务器返回的 SFTP 改名响应无效";
const INTERRUPTED: &str = "远程改名通信中断，请核对目标文件";
const REFUSED: &str = "服务器不支持覆盖或拒绝改名，请重试并选择自动重命名";

// Check counts against the unfilled suffix before advancing, just as in
// files::copy. A broken channel must not panic the session's queue worker.
fn receive(stream: &mut impl Read, mut remaining: &mut [u8]) -> Result<()> {
    while !remaining.is_empty() {
        match stream.read(remaining) {
            Ok(0) => return Err(INTERRUPTED.into()),
            Ok(n) => remaining = remaining.get_mut(n..).ok_or(INVALID)?,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err(INTERRUPTED.into()),
        }
    }
    Ok(())
}

fn packet(stream: &mut impl Read) -> Result<Vec<u8>> {
    let mut len = [0; 4];
    receive(stream, &mut len)?;
    let n = u32::from_be_bytes(len) as usize;
    if !(5..=64 * 1024).contains(&n) { return Err(INVALID.into()); }
    let mut bytes = vec![0; n];
    receive(stream, &mut bytes)?;
    Ok(bytes)
}

fn field<'a>(data: &mut &'a [u8]) -> Result<&'a [u8]> {
    let len = data.split_off(..4).ok_or(INVALID)?;
    let n = u32::from_be_bytes(len.try_into().unwrap()) as usize;
    data.split_off(..n).ok_or_else(|| INVALID.into())
}

fn string(out: &mut Vec<u8>, value: &[u8]) {
    out.extend_from_slice(&(value.len() as u32).to_be_bytes());
    out.extend_from_slice(value);
}

// An empty language tag is common. Check subtag syntax only, without a
// language registry. Allow numeric region subtags such as es-419.
fn valid_language(tag: &[u8]) -> bool {
    tag.is_empty() || tag.split(|&b| b == b'-').enumerate().all(|(index, part)| {
        (1..=8).contains(&part.len()) && part.iter().all(|b|
            b.is_ascii_alphabetic() || (index != 0 && b.is_ascii_digit()))
    })
}

fn send(stream: &mut impl Write, body: &[u8]) -> Result<()> {
    let mut bytes = Vec::with_capacity(body.len() + 4);
    string(&mut bytes, body);
    let mut remaining = bytes.as_slice();
    while !remaining.is_empty() {
        match stream.write(remaining) {
            Ok(0) => return Err(INTERRUPTED.into()),
            Ok(n) => remaining = remaining.get(n..).ok_or(INTERRUPTED)?,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err(INTERRUPTED.into()),
        }
    }
    Ok(())
}

fn extended(channel: &mut (impl Read + Write), from: &str, to: &str, control: &Control) -> Result<bool> {
    send(channel, &[1, 0, 0, 0, 3])?; // INIT v3
    let version = packet(channel)?;
    let mut attrs = version.strip_prefix(&[2, 0, 0, 0, 3]).ok_or(INVALID)?;
    let mut rename_version = None;
    while !attrs.is_empty() {
        let key = field(&mut attrs)?;
        let value = field(&mut attrs)?;
        // SSH names are printable US-ASCII tokens (RFC 4251, section 6).
        if !(1..=64).contains(&key.len()) || key.iter().any(|b| !b.is_ascii_graphic() || *b == b',') {
            return Err(INVALID.into());
        }
        // Only this extension has a decimal version here. A malformed version
        // must not be mistaken for permission to try the standard rename.
        if key == EXTENSION {
            if value.is_empty() || !value.iter().all(u8::is_ascii_digit) || rename_version.is_some() {
                return Err(INVALID.into());
            }
            rename_version = Some(value);
        }
    }
    if rename_version != Some(b"1".as_slice()) { return Ok(false); }

    let mut request = vec![200, 0, 0, 0, 1]; // EXTENDED, request id 1
    for value in [EXTENSION, from.as_bytes(), to.as_bytes()] { string(&mut request, value); }
    control.commit()?;
    send(channel, &request)?;
    let status = packet(channel)?;
    let mut data = status.strip_prefix(&[101, 0, 0, 0, 1]).ok_or(INVALID)?;
    let code = data.split_off(..4).ok_or(INVALID)?;
    // Accept the legacy code-only reply. If present, the v3 message and
    // language tag must both be complete. Never forward peer diagnostics.
    if !data.is_empty() {
        let message = field(&mut data)?;
        let language = field(&mut data)?;
        if !data.is_empty() || std::str::from_utf8(message).is_err() || !valid_language(language) {
            return Err(INVALID.into());
        }
    }
    if code != [0; 4] { return Err(REFUSED.into()); }
    Ok(true)
}

pub(super) fn replace(remote: &Remote, from: &str, to: &str, control: &Control) -> Result<()> {
    control.check()?;
    let mut channel = remote.session.channel_session().map_err(|_| "无法打开 SFTP 改名通道")?;
    channel.subsystem("sftp").map_err(|_| "无法启动 SFTP 改名通道")?;
    if extended(&mut channel, from, to, control)? { return Ok(()); }
    drop(channel);
    // Only fall back when no request has been sent. A lost status is ambiguous.
    let sftp = remote.session.sftp().map_err(|_| "无法启动 SFTP 子系统")?;
    control.commit()?;
    sftp.rename(Path::new(from), Path::new(to), Some(RenameFlags::OVERWRITE | RenameFlags::ATOMIC))
        .map_err(|_| REFUSED.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Channel { input: std::io::Cursor<Vec<u8>>, sent: Vec<u8> }
    impl Read for Channel {
        fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> { self.input.read(b) }
    }
    impl Write for Channel {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> { self.sent.write(b) }
        fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
    }

    fn with_attrs(attrs: &[u8], reply: &[u8]) -> Channel {
        let mut hello = vec![2,0,0,0,3];
        hello.extend_from_slice(attrs);
        let mut bytes = vec![];
        send(&mut bytes, &hello).unwrap();
        send(&mut bytes, reply).unwrap();
        Channel { input: std::io::Cursor::new(bytes), sent: vec![] }
    }

    fn fixture(ext: bool, reply: &[u8]) -> Channel {
        let mut attrs = vec![];
        if ext { string(&mut attrs, EXTENSION); string(&mut attrs, b"1"); }
        with_attrs(&attrs, reply)
    }

    // Fragment both directions so the reported count must fit the remaining
    // slice, not just the original packet. Interrupt once per direction.
    struct Fragmented {
        channel: Channel,
        bad_read: Option<usize>,
        bad_write: Option<(usize, usize)>,
        interrupt_read: bool,
        interrupt_write: bool,
    }
    impl Fragmented {
        fn new() -> Self {
            Self {
                channel: fixture(true, &[101,0,0,0,1,0,0,0,0]),
                bad_read: None, bad_write: None, interrupt_read: true, interrupt_write: true,
            }
        }
    }
    impl Read for Fragmented {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if std::mem::take(&mut self.interrupt_read) {
                return Err(std::io::ErrorKind::Interrupted.into());
            }
            if Some(self.channel.input.position() as usize) == self.bad_read {
                return Ok(buf.len() + 1);
            }
            let n = buf.len().min(1);
            self.channel.read(&mut buf[..n])
        }
    }
    impl Write for Fragmented {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            if std::mem::take(&mut self.interrupt_write) {
                return Err(std::io::ErrorKind::Interrupted.into());
            }
            if let Some((offset, count)) = self.bad_write {
                if self.channel.sent.len() == offset { return Ok(count); }
            }
            self.channel.write(&buf[..buf.len().min(1)])
        }
        fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
    }

    #[test]
    fn interrupted_one_byte_transfers_preserve_exactly_one_unicode_request() {
        let mut io = Fragmented::new();
        assert_eq!(extended(&mut io, "旧", "新📄", &Control::default()), Ok(true));
        let mut sent = io.channel.sent.as_slice();
        assert_eq!(packet(&mut sent).unwrap(), [1,0,0,0,3]);
        let request = packet(&mut sent).unwrap();
        let mut args = &request[5..];
        assert_eq!(field(&mut args).unwrap(), EXTENSION);
        assert_eq!(field(&mut args).unwrap(), "旧".as_bytes());
        assert_eq!(field(&mut args).unwrap(), "新📄".as_bytes());
        assert!(args.is_empty() && sent.is_empty());
    }

    #[test]
    fn overreported_reads_in_either_header_or_body_stop_at_that_byte() {
        let end = Fragmented::new().channel.input.get_ref().len();
        let version = end - 13;
        for offset in [3, version - 1, version + 3, end - 1] {
            let mut io = Fragmented::new();
            io.bad_read = Some(offset);
            let control = Control::default();
            assert_eq!(extended(&mut io, "a", "b", &control), Err(INVALID.into()));
            assert_eq!(control.lock().committing, offset >= version);
            assert_eq!(io.channel.input.position() as usize, offset);
            let mut sent = io.channel.sent.as_slice();
            assert_eq!(packet(&mut sent).unwrap()[0], 1);
            if offset >= version { assert_eq!(packet(&mut sent).unwrap()[0], 200); }
            assert!(sent.is_empty());
        }
    }

    #[test]
    fn zero_or_overreported_writes_do_not_retry_a_partial_init_or_rename() {
        for (offset, count) in [(8, 0), (8, 2), (10, 0), (10, usize::MAX)] {
            let mut io = Fragmented::new();
            io.bad_write = Some((offset, count));
            let control = Control::default();
            assert_eq!(extended(&mut io, "a", "b", &control), Err(INTERRUPTED.into()));
            assert_eq!(control.lock().committing, offset >= 9);
            assert_eq!(io.channel.sent.len(), offset);
        }
    }

    #[test]
    fn openssh_atomic_rename_uses_length_delimited_paths_and_matching_status() {
        let mut channel = fixture(true, &[101,0,0,0,1,0,0,0,0]);
        let control = Control::default();
        assert!(extended(&mut channel, "a.part", "b c", &control).unwrap());
        assert!(control.lock().committing);
        let mut sent = &channel.sent[..];
        assert_eq!(packet(&mut sent).unwrap(), [1,0,0,0,3]);
        let request = packet(&mut sent).unwrap();
        assert_eq!(&request[..5], &[200,0,0,0,1]);
        let mut data = &request[5..];
        assert_eq!(field(&mut data).unwrap(), EXTENSION);
        assert_eq!(field(&mut data).unwrap(), b"a.part");
        assert_eq!(field(&mut data).unwrap(), b"b c");
        assert!(data.is_empty() && sent.is_empty());
    }

    #[test]
    fn no_blind_second_rename_on_malformed_or_failed_reply() {
        for status in [&[101,0,0,0,1,0,0,0,4][..], &[101,0,0,0,2,0,0,0,0], &[101]] {
            assert!(extended(&mut fixture(true, status), "a", "b", &Control::default()).is_err());
        }
        let mut unsupported = fixture(false, &[]);
        assert!(!extended(&mut unsupported, "a", "b", &Control::default()).unwrap());
        assert_eq!(unsupported.sent.len(), 9);
        assert!(packet(&mut &[255; 4][..]).is_err());
    }

    #[test]
    fn version_packet_and_binary_extension_data_use_byte_limits() {
        for n in [65536, 65537] {
            let mut attrs = vec![];
            string(&mut attrs, b"other");
            // VERSION header, name and two string lengths count toward the packet.
            let len = n - 5 - attrs.len() - 4;
            string(&mut attrs, &vec![0xff; len]);
            let mut channel = with_attrs(&attrs, &[]);
            let result = extended(&mut channel, "a", "b", &Control::default());
            if n == 65536 {
                assert_eq!(result, Ok(false));
            } else {
                assert_eq!(result, Err(INVALID.into()));
                assert_eq!(channel.input.position(), 4);
            }
            assert_eq!(channel.sent.len(), 9);
        }
    }

    #[test]
    fn malformed_extension_names_cannot_select_either_rename_path() {
        for key in [&b""[..], b"bad name", b"bad,key", b"name\x7f", b"name\0",
                    b"\xff", "名称".as_bytes(), &[b'x'; 65]] {
            for advertise in [false, true] {
                let mut attrs = Vec::new();
                if advertise {
                    string(&mut attrs, EXTENSION);
                    string(&mut attrs, b"1");
                }
                string(&mut attrs, key);
                string(&mut attrs, b"opaque");
                let mut channel = with_attrs(&attrs, &[101,0,0,0,1,0,0,0,0]);
                let control = Control::default();
                assert_eq!(extended(&mut channel, "a", "b", &control), Err(INVALID.into()));
                assert!(!control.lock().committing);
                assert_eq!(channel.sent.len(), 9); // INIT only, no fallback.
            }
        }
    }

    #[test]
    fn extension_data_is_opaque_except_for_the_rename_version() {
        let mut attrs = Vec::new();
        for value in [&b""[..], b"\xff\0\x1b"] {
            string(&mut attrs, &[b'x'; 64]);
            string(&mut attrs, value);
        }
        string(&mut attrs, EXTENSION);
        for value in [&b""[..], b"-1", b"+1", b"1\0", b"1\n", "１".as_bytes(),
                      b"1.0", b"2", b"1"] {
            let mut fields = attrs.clone();
            string(&mut fields, value);
            let mut channel = with_attrs(&fields, &[101,0,0,0,1,0,0,0,0]);
            let control = Control::default();
            let expected = match value {
                b"1" => Ok(true),
                b"2" => Ok(false),
                _ => Err(INVALID.into()),
            };
            assert_eq!(extended(&mut channel, "a", "b", &control), expected, "{value:?}");
            assert_eq!(control.lock().committing, value == b"1");
            assert_eq!(channel.sent.len() > 9, value == b"1");
        }
    }

    #[test]
    fn status_budget_includes_the_code_message_and_language_after_commit() {
        for n in [65536, 65537] {
            let mut reply = vec![101,0,0,0,1,0,0,0,0];
            let len = n - reply.len() - 8 - 2;
            string(&mut reply, &vec![b'x'; len]);
            string(&mut reply, b"en");
            assert_eq!(reply.len(), n);
            let mut channel = fixture(true, &reply);
            let control = Control::default();
            let result = extended(&mut channel, "原文件", "目标", &control);
            assert!(control.lock().committing);
            if n == 65536 {
                assert_eq!(result, Ok(true));
            } else {
                assert_eq!(result, Err(INVALID.into()));
                assert_eq!(channel.input.get_ref().len() - channel.input.position() as usize, n);
            }
            let mut sent = channel.sent.as_slice();
            assert_eq!(packet(&mut sent).unwrap()[0], 1);
            assert_eq!(packet(&mut sent).unwrap()[0], 200);
            assert!(sent.is_empty());
        }
    }

    #[test]
    fn high_bit_status_codes_are_failures_and_lengths_cannot_wrap() {
        for n in [0x8000_0000_u32, u32::MAX] {
            let mut status = vec![101,0,0,0,1];
            status.extend_from_slice(&n.to_be_bytes());
            assert_eq!(extended(&mut fixture(true, &status), "a", "b", &Control::default()),
                Err(REFUSED.into()));
            for has_message in [false, true] {
                let mut reply = vec![101,0,0,0,1,0,0,0,0];
                if has_message { string(&mut reply, b"private\x1b[31m"); }
                reply.extend_from_slice(&n.to_be_bytes());
                let control = Control::default();
                assert_eq!(extended(&mut fixture(true, &reply), "a", "b", &control),
                    Err(INVALID.into()));
                assert!(control.lock().committing);
            }
        }
    }

    #[test]
    fn incomplete_or_duplicate_rename_advertisements_never_reach_commit() {
        let mut key = vec![];
        string(&mut key, EXTENSION);
        let mut bad = vec![key.clone(), vec![0, 0, 0], vec![0xff; 4]];
        for value in [b"1", b"2"] {
            let mut attrs = key.clone();
            string(&mut attrs, value);
            attrs.extend_from_slice(&key);
            bad.push(attrs.clone());
            attrs.extend_from_slice(&u32::MAX.to_be_bytes());
            bad.push(attrs);
            let mut duplicate = key.clone();
            string(&mut duplicate, value);
            duplicate.extend_from_slice(&key);
            string(&mut duplicate, b"1");
            bad.push(duplicate);
        }
        for attrs in bad {
            let mut channel = with_attrs(&attrs, &[101,0,0,0,1,0,0,0,0]);
            let control = Control::default();
            assert_eq!(extended(&mut channel, "a", "b", &control), Err(INVALID.into()));
            assert!(!control.lock().committing);
            assert_eq!(channel.sent.len(), 9);
        }
    }

    #[test]
    fn every_truncated_frame_fails_on_the_correct_side_of_commit() {
        let mut channel = fixture(true, &[101,0,0,0,1,0,0,0,0]);
        let bytes = channel.input.into_inner();
        let version_end = bytes.len() - 13;
        for end in 0..bytes.len() {
            channel.input = std::io::Cursor::new(bytes[..end].to_vec());
            channel.sent.clear();
            let control = Control::default();
            assert_eq!(extended(&mut channel, "a", "b", &control), Err(INTERRUPTED.into()));
            assert_eq!(control.lock().committing, end >= version_end);
            let mut sent = channel.sent.as_slice();
            assert_eq!(packet(&mut sent).unwrap()[0], 1);
            if end >= version_end { assert_eq!(packet(&mut sent).unwrap()[0], 200); }
            assert!(sent.is_empty());
        }
    }

    #[test]
    fn success_requires_complete_utf8_even_when_message_length_matches() {
        let message = "已完成📄".as_bytes();
        for cut in 1..4 {
            let mut status = vec![101,0,0,0,1,0,0,0,0];
            string(&mut status, &message[..message.len() - cut]);
            string(&mut status, b"zh-Hans");
            let mut channel = fixture(true, &status);
            let control = Control::default();
            assert_eq!(extended(&mut channel, "a", "b", &control), Err(INVALID.into()));
            assert!(control.lock().committing);
            let mut sent = channel.sent.as_slice();
            assert_eq!(packet(&mut sent).unwrap()[0], 1);
            assert_eq!(packet(&mut sent).unwrap()[0], 200);
            assert!(sent.is_empty());
        }
    }

    #[test]
    fn status_language_uses_ascii_subtags_or_an_empty_string() {
        for (tag, valid) in [
            (&b""[..], true), (b"zh-Hant-TW", true), (b"es-419", true),
            (b"x-abcdefgh", true), (b"x-abcdefghi", false),
            (b"en--US", false), (b"en-", false), (b"-US", false),
            (b"1-en", false), (b"en\0", false), (b"en\n", false),
            (b"en\x1b", false), (b"\xff", false), ("中".as_bytes(), false),
            ("zh-\u{202e}CN".as_bytes(), false),
        ] {
            let mut status = vec![101,0,0,0,1,0,0,0,0];
            string(&mut status, if tag.is_empty() { b"" } else { "已完成📄".as_bytes() });
            string(&mut status, tag);
            let result = extended(&mut fixture(true, &status), "a", "b", &Control::default());
            assert_eq!(result, if valid { Ok(true) } else { Err(INVALID.into()) }, "{tag:?}");
        }
    }

    #[test]
    fn status_tail_is_either_absent_or_two_complete_fields() {
        let mut status = vec![101,0,0,0,1,0,0,0,0];
        let bare = status.len();
        string(&mut status, "完成".as_bytes());
        string(&mut status, b"zh");
        let full = status.len();
        status.push(0);
        for end in bare..=status.len() {
            let control = Control::default();
            let result = extended(&mut fixture(true, &status[..end]), "a", "b", &control);
            assert!(control.lock().committing);
            if end == bare || end == full {
                assert_eq!(result, Ok(true));
            } else {
                assert_eq!(result, Err(INVALID.into()), "length {end}");
            }
        }
        let mut refused = vec![101,0,0,0,1,0,0,0,4];
        string(&mut refused, b"private\x1b[31m");
        string(&mut refused, b"");
        assert_eq!(extended(&mut fixture(true, &refused), "a", "b", &Control::default()),
            Err(REFUSED.into()));
    }
}

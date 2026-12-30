//! ssh2 exposes only standard RENAME. On SFTP v3 its flags are not sent.
//! Negotiate the OpenSSH atomic replacement extension on a short-lived SFTP
//! channel of the same authenticated session. No shell command or delete.
use super::{Control, Remote, Result};
use ssh2::RenameFlags;
use std::{io::{Read, Write}, path::Path};

const EXTENSION: &[u8] = b"posix-rename@openssh.com";
const INVALID: &str = "服务器返回的 SFTP 改名响应无效";
const INTERRUPTED: &str = "远程改名通信中断，请核对目标文件";
const REFUSED: &str = "服务器不支持覆盖或拒绝改名，请重试并选择自动重命名";

fn packet(stream: &mut impl Read) -> Result<Vec<u8>> {
    let mut len = [0; 4];
    stream.read_exact(&mut len).map_err(|_| INTERRUPTED)?;
    let n = u32::from_be_bytes(len) as usize;
    if !(5..=64 * 1024).contains(&n) { return Err(INVALID.into()); }
    let mut bytes = vec![0; n];
    stream.read_exact(&mut bytes).map_err(|_| INTERRUPTED)?;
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

fn send(stream: &mut impl Write, body: &[u8]) -> Result<()> {
    let mut bytes = Vec::with_capacity(body.len() + 4);
    string(&mut bytes, body);
    stream.write_all(&bytes).map_err(|_| INTERRUPTED.into())
}

fn extended(channel: &mut (impl Read + Write), from: &str, to: &str, control: &Control) -> Result<bool> {
    send(channel, &[1, 0, 0, 0, 3])?; // INIT v3
    let version = packet(channel)?;
    let mut attrs = version.strip_prefix(&[2, 0, 0, 0, 3]).ok_or(INVALID)?;
    let mut supported = false;
    while !attrs.is_empty() {
        let key = field(&mut attrs)?;
        let value = field(&mut attrs)?;
        supported |= key == EXTENSION && value == b"1";
    }
    if !supported { return Ok(false); }

    let mut request = vec![200, 0, 0, 0, 1]; // EXTENDED, request id 1
    for value in [EXTENSION, from.as_bytes(), to.as_bytes()] { string(&mut request, value); }
    control.commit()?;
    send(channel, &request)?;
    let status = packet(channel)?;
    let code = status.strip_prefix(&[101, 0, 0, 0, 1]).and_then(|s| s.get(..4)).ok_or(INVALID)?;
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

    fn fixture(ext: bool, reply: &[u8]) -> Channel {
        let mut hello = vec![2,0,0,0,3];
        if ext { string(&mut hello, EXTENSION); string(&mut hello, b"1"); }
        let mut bytes = vec![];
        send(&mut bytes, &hello).unwrap();
        send(&mut bytes, reply).unwrap();
        Channel { input: std::io::Cursor::new(bytes), sent: vec![] }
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
}

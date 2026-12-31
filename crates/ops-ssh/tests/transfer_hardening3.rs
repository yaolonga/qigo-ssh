//! Synthetic download metadata and byte streams only. No SSH transport.
use ops_ssh::{
    transfer::{snapshot, Download, Phase, Policy, Queue, Request, Snapshot},
    Store,
};
use std::{
    fs,
    io::{self, Cursor, Read},
    path::PathBuf,
    time::{Duration, Instant},
};
use tempfile::{tempdir, TempDir};

const CHUNK: usize = 64 * 1024;

struct Fixture {
    root: TempDir,
    queue: Queue,
}

impl Fixture {
    fn new<R: Read>(
        open: impl Fn(&str) -> io::Result<(R, Option<u64>)> + Send + Sync + 'static,
    ) -> Self {
        let root = tempdir().unwrap();
        fs::create_dir(root.path().join("out")).unwrap();
        let queue = Queue::with_download_source(
            "fixture".into(), "模拟传输".into(), Store(root.path().into()), open,
        );
        Self { root, queue }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.path().join("out").join(name)
    }

    fn download(&self, name: &str) -> Request {
        Request::download("/源", name.into(), self.path(name), None).unwrap()
    }

    fn run(&self, requests: Vec<Request>) -> Snapshot {
        let count = requests.len();
        assert_eq!(self.queue.enqueue(requests), Ok(count));
        self.idle()
    }

    fn idle(&self) -> Snapshot {
        let start = Instant::now();
        while self.queue.active() {
            assert!(start.elapsed() < Duration::from_secs(10), "queue did not stop");
            std::thread::sleep(Duration::from_millis(2));
        }
        snapshot(std::slice::from_ref(&self.queue))
    }
}

#[cfg(unix)]
#[test]
fn rename_counts_the_original_parent_spelling_at_4096_and_4097_bytes() {
    for limit in [4096, 4097] {
        let f = Fixture::new(|path| {
            let data = if path == "/源/名" { b"old" } else { b"new" };
            Ok((data.as_slice(), Some(3)))
        });
        // Repeated separators keep the real directory short even on filesystems
        // with a lower path limit. Only the spelling supplied to the queue grows.
        let mut local = f.path("").into_os_string();
        local.push("/".repeat(limit - local.len() - "名 (1)".len()));
        local.push("名");
        assert_eq!(local.len() + " (1)".len(), limit);
        let next = Request::download("/源", "new".into(), local.into(), None).unwrap();
        let waiting = f.run(vec![f.download("名"), next]);
        assert!(waiting.rows[1].conflict);
        f.queue.resolve(&waiting.rows[1].id, Policy::Rename, false).unwrap();
        let view = f.idle();
        let row = &view.rows[1];
        assert_eq!(fs::read(f.path("名")).unwrap(), b"old");
        if limit == 4096 {
            assert_eq!(row.phase, Phase::Completed);
            assert_eq!(fs::read(f.path("名 (1)")).unwrap(), b"new");
        } else {
            assert_eq!(row.phase, Phase::Failed);
            assert_eq!(row.reason, "本地文件路径无效或过长");
            assert_eq!(row.progress.bytes, 0);
            assert_eq!(fs::read_dir(f.path("")).unwrap().count(), 1);
        }
    }
}

#[test]
fn malformed_or_truncated_download_records_and_repeated_fields_fail_as_a_batch() {
    let valid = r#"[{"name":"记录","size":1}]"#.as_bytes();
    for end in 0..valid.len() {
        assert!(serde_json::from_slice::<Vec<Download>>(&valid[..end]).is_err());
    }
    for bad in [
        r#"{}"#, r#"{"name":null}"#, r#"{"name":"\ud800"}"#,
        r#"{"name":"a","na\u006de":"a"}"#,
        r#"{"name":"a","size":null,"size":null}"#,
        r#"{"name":"a","size":1,"s\u0069ze":2}"#,
        r#"{"name":"a","path":"other"}"#,
    ] {
        let batch = format!(r#"[{{"name":"ok"}},{bad}]"#);
        assert!(serde_json::from_str::<Vec<Download>>(&batch).is_err(), "{bad}");
    }
    let mut bytes = valid.to_vec();
    bytes[10] = 0xff;
    assert!(serde_json::from_slice::<Vec<Download>>(&bytes).is_err());
}

#[test]
fn size_hints_reject_negative_fractional_and_overflowing_numbers_without_rounding() {
    let decode = |value: &str| {
        serde_json::from_str::<Download>(&format!(r#"{{"name":"x","size":{value}}}"#))
    };
    assert_eq!(decode("0").unwrap().size, Some(0));
    assert_eq!(decode(&u64::MAX.to_string()).unwrap().size, Some(u64::MAX));
    assert_eq!(decode("null").unwrap().size, None);
    assert_eq!(serde_json::from_str::<Download>(r#"{"name":"x"}"#).unwrap().size, None);
    let overflow = (u128::from(u64::MAX) + 1).to_string();
    for bad in ["-1", "-0", "1.0", "0.5", "1e2", "1e999", "true", r#""1""#, &overflow] {
        assert!(decode(bad).is_err(), "{bad}");
    }
}

#[test]
fn invisible_controls_in_paths_stop_before_the_dialog_or_queue_worker() {
    let f = Fixture::new(|_| Ok((io::empty(), None)));
    for c in [
        '\u{00ad}', '\u{034f}', '\u{180e}', '\u{2061}', '\u{2064}', '\u{206a}', '\u{206f}',
        '\u{fff9}', '\u{fffb}', '\u{1d173}', '\u{1d17a}', '\u{e0001}', '\u{e0020}', '\u{e007f}',
    ] {
        let bad = format!("文{c}件");
        assert!(Request::check_download("/源", &bad).is_err(), "{c:?}");
        assert!(Request::check_download(&bad, "ok").is_err());
        for request in [
            Request::download("/源", bad.clone(), f.path("copy"), None).unwrap(),
            Request::download(&bad, "src".into(), f.path("copy"), None).unwrap(),
            Request::download("/源", "src".into(), f.path(&bad), None).unwrap(),
            Request::download("/源", "src".into(), f.path(&bad).join("copy"), None).unwrap(),
            Request::upload("/源", f.path(&bad)).unwrap(),
            Request::upload(&bad, f.path("src")).unwrap(),
        ] {
            assert!(f.queue.enqueue(vec![f.download("first"), request]).is_err());
            assert!(!f.queue.active() && f.queue.rows().is_empty());
        }
    }
    assert_eq!(fs::read_dir(f.path("")).unwrap().count(), 0);
    assert!(Store(f.root.path().into()).audit().read().unwrap().events.is_empty());
}

#[test]
fn escaped_formatting_cannot_supply_a_filename_or_directory_on_its_own() {
    for escaped in [r"\u200b", r"\u202e", r"\udb40\udc61", r"\u200c\u200d", r" \ufe0f",
                    r"\u180b\udb40\udd00"] {
        let item: Download = serde_json::from_str(&format!(r#"{{"name":"{escaped}"}}"#)).unwrap();
        assert!(Request::check_download(".", &item.name).is_err(), "{escaped}");
        assert!(Request::check_download(&format!("/a/{}/b", item.name), "x").is_err());
    }
}

#[test]
fn decoded_byte_limit_preserves_joined_emoji_and_repeated_entries() {
    let prefix = "🧑‍💻 ✈️ e\u{301} a\u{200c}b";
    let name = format!("{prefix}{}", "x".repeat(255 - prefix.len()));
    let escaped = name.replace('🧑', r"\ud83e\uddd1");
    let json = format!(r#"[{{"name":"{escaped}"}},{{"name":"{escaped}","size":0}}]"#);
    let items: Vec<Download> = serde_json::from_str(&json).unwrap();
    assert_eq!(items[0].name.len(), 255);
    assert!(Request::check_download("/源", &format!("{}x", items[0].name)).is_err());
    let path = format!("/源/{name}");
    let f = Fixture::new(move |p| {
        if p != path { return Err(io::ErrorKind::InvalidData.into()); }
        Ok((io::empty(), None))
    });
    let view = f.run(items.into_iter().enumerate().map(|(i, item)| {
        Request::check_download("/源", &item.name).unwrap();
        Request::download("/源", item.name, f.path(&i.to_string()), item.size).unwrap()
    }).collect());
    assert_eq!(view.rows.len(), 2);
    assert_ne!(view.rows[0].id, view.rows[1].id);
    for row in &view.rows {
        assert_eq!(row.name, name);
        assert_eq!(row.phase, Phase::Completed);
        assert_eq!((row.progress.total, row.progress.percent), (Some(0), Some(100)));
        assert_eq!(fs::metadata(f.path(&row.destination)).unwrap().len(), 0);
    }
}

#[test]
fn chunk_boundary_and_eof_distinguish_empty_truncated_and_excess_output() {
    let f = Fixture::new(|path| {
        let (actual, expected) = match path {
            "/源/empty" => (0, 1),
            "/源/short" => (CHUNK, CHUNK + 1),
            "/源/excess" => (CHUNK + 1, CHUNK),
            "/源/exact" => (CHUNK, CHUNK),
            "/源/next" => (CHUNK + 1, CHUNK + 1),
            _ => return Err(io::ErrorKind::InvalidInput.into()),
        };
        Ok((Cursor::new(vec![0xff; actual]), Some(expected as u64)))
    });
    let names = ["empty", "short", "excess", "exact", "next"];
    let view = f.run(names.map(|name| f.download(name)).into());
    for (row, written) in view.rows[..3].iter().zip([0, CHUNK, CHUNK]) {
        assert_eq!(row.phase, Phase::Failed);
        assert_eq!(row.reason, "源文件大小发生变化，请重试");
        assert_eq!(row.progress.bytes, written as u64);
        assert!(!f.path(&row.name).exists());
    }
    for (row, n) in view.rows[3..].iter().zip([CHUNK, CHUNK + 1]) {
        assert_eq!(row.phase, Phase::Completed);
        assert_eq!(fs::read(f.path(&row.name)).unwrap(), vec![0xff; n]);
    }
    assert_eq!(view.progress.bytes, (2 * CHUNK + 1) as u64);
    assert_eq!(fs::read_dir(f.path("")).unwrap().count(), 2);
}

#[test]
fn retry_interrupted_reads_but_require_clean_eof_even_after_the_last_byte() {
    struct Source { step: usize, fail: bool }
    const DATA: &[u8] = b"\0\xff\x1b\r\n";
    impl Read for Source {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.step += 1;
            match self.step {
                1 | 3 => Err(io::ErrorKind::Interrupted.into()),
                2 => (&DATA[..]).read(buf),
                _ if self.fail => Err(io::Error::other("fixture details\x1b[31m")),
                _ => Ok(0),
            }
        }
    }
    let f = Fixture::new(|path| {
        Ok((Source { step: 0, fail: path == "/源/bad" }, Some(DATA.len() as u64)))
    });
    let view = f.run(vec![f.download("bad"), f.download("good")]);
    let bad = &view.rows[0];
    assert_eq!(bad.phase, Phase::Failed);
    assert!(bad.retryable);
    assert_eq!((bad.progress.bytes, bad.progress.percent), (DATA.len() as u64, Some(99)));
    assert_eq!(bad.reason, "读取源文件中断，请检查连接和权限");
    assert_eq!(view.rows[1].phase, Phase::Completed);
    assert_eq!(fs::read(f.path("good")).unwrap(), DATA);
    assert_eq!(fs::read_dir(f.path("")).unwrap().count(), 1);
}

#[test]
fn impossible_read_count_fails_only_that_job_without_leaking_a_partial_file() {
    struct Source { first: bool, bad: bool }
    impl Read for Source {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.first {
                self.first = false;
                buf[0] = 42;
                return Ok(1);
            }
            Ok(if self.bad { buf.len() + 1 } else { 0 })
        }
    }
    let f = Fixture::new(|path| Ok((Source { first: true, bad: path == "/源/bad" }, None)));
    let view = f.run(vec![f.download("bad"), f.download("good")]);
    assert_eq!(view.rows[0].phase, Phase::Failed);
    assert_eq!(view.rows[0].reason, "源文件返回的读取长度无效");
    assert_eq!(view.rows[0].progress.bytes, 1);
    assert_eq!(view.rows[1].phase, Phase::Completed);
    assert_eq!(view.progress.bytes, 1);
    assert_eq!(fs::read(f.path("good")).unwrap(), [42]);
    assert_eq!(fs::read_dir(f.path("")).unwrap().count(), 1);
}

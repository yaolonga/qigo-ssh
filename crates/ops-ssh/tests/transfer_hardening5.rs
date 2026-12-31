//! Synthetic conflict choices, paths and download streams. No SSH session.
use ops_ssh::{
    transfer::{Download, Phase, Policy, Queue, Request, Row},
    Store,
};
use std::{
    fs,
    io::{self, Read},
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};
use tempfile::tempdir;

fn idle(queue: &Queue) -> Vec<Row> {
    let start = Instant::now();
    while queue.active() {
        assert!(start.elapsed() < Duration::from_secs(10), "queue did not stop");
        std::thread::sleep(Duration::from_millis(2));
    }
    queue.rows()
}

#[test]
fn conflict_choices_require_a_string_even_for_known_keys_with_null_values() {
    for (name, expected) in [
        ("skip", Policy::Skip), ("overwrite", Policy::Overwrite), ("rename", Policy::Rename),
    ] {
        let text = format!(r#""{name}""#);
        assert_eq!(serde_json::from_str::<Policy>(&text).unwrap(), expected);
        for bad in [format!(r#"{{"{name}":null}}"#), format!("[{text}]"),
                    format!(r#"{{"{name}":false}}"#)] {
            assert!(serde_json::from_str::<Policy>(&bad).is_err(), "{bad}");
            let value = serde_json::from_str(&bad).unwrap();
            assert!(serde_json::from_value::<Policy>(value).is_err());
        }
    }
}

#[test]
fn only_a_complete_decoded_choice_can_confirm_a_conflict() {
    let escaped = br#""overwr\u0069te""#;
    assert_eq!(serde_json::from_reader::<_, Policy>(&escaped[..]).unwrap(), Policy::Overwrite);
    for end in 0..escaped.len() {
        assert!(serde_json::from_slice::<Policy>(&escaped[..end]).is_err());
    }
    for bad in [
        r#""""#, r#""overwrite ""#, r#""overwrite\u0000""#, r#""over\u202ewrite""#,
        r#""overwr\u0131te""#, r#""overwrite\ud800""#, r#""overwrite""skip""#,
        r#"{"overwrite":null,"overwr\u0069te":null}"#, "null", "-1", "-0", "0", "1",
        "18446744073709551615", "18446744073709551616", "1e999",
    ] {
        assert!(serde_json::from_str::<Policy>(bad).is_err(), "{bad}");
    }
}

#[test]
fn invalid_conflict_text_is_never_copied_into_diagnostics() {
    for suffix in ["\u{1b}\u{202e}".to_owned(), "文".repeat(65536)] {
        let text = format!("fixture{suffix}");
        let wire = serde_json::to_vec(&text).unwrap();
        for result in [
            serde_json::from_slice::<Policy>(&wire),
            serde_json::from_value::<Policy>(text.into()),
        ] {
            let error = result.unwrap_err().to_string();
            assert!(!error.contains("fixture") && error.len() < 128);
        }
    }
}

#[test]
fn reserved_default_ignorables_cannot_hide_in_a_decoded_path_segment() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let queue = Queue::with_download_source(
        "id".into(), "示例".into(), Store(dir.path().into()), |_| Ok((io::empty(), None)),
    );
    let path = dir.path().join("目标");
    let first = Request::download("/源", "正常".into(), path.clone(), None).unwrap();
    for c in ['\u{2065}', '\u{fff0}', '\u{fff8}', '\u{e0000}', '\u{e0002}', '\u{e001f}',
              '\u{e0080}', '\u{e00ff}', '\u{e01f0}', '\u{e0fff}'] {
        let mut units = [0; 2];
        let escaped: String = c.encode_utf16(&mut units).iter()
            .map(|unit| format!(r"\u{unit:04x}")).collect();
        let json = format!(r#"{{"name":"前{escaped}后"}}"#);
        let name = serde_json::from_str::<Download>(&json).unwrap().name;
        let remote = format!("/源/{name}/子");
        assert!(Request::check_download(".", &name).is_err(), "{c:?}");
        assert!(Request::check_download(&remote, "文件").is_err());
        for bad in [
            Request::download(".", name.clone(), path.clone(), None).unwrap(),
            Request::download(&remote, "文件".into(), path.clone(), None).unwrap(),
            Request::download(".", "文件".into(), dir.path().join(c.to_string()).join("x"), None).unwrap(),
            Request::upload(".", dir.path().join(name)).unwrap(),
        ] {
            assert!(queue.enqueue(vec![first.clone(), bad]).is_err());
            assert!(queue.rows().is_empty() && !queue.active());
        }
    }
    for c in ['\u{e0100}', '\u{e01ef}', '\u{e1000}'] {
        Request::check_download("/源", &format!("字{c}")).unwrap();
    }
    assert!(!path.exists());
    assert!(db.audit().read().unwrap().events.is_empty());
}

#[test]
fn failed_reopen_drops_the_pre_confirmation_size_and_never_uses_the_hint() {
    for policy in [Policy::Overwrite, Policy::Rename] {
        let dir = tempdir().unwrap();
        let db = Store(dir.path().into());
        let path = dir.path().join("同名");
        let opens = AtomicUsize::new(0);
        let queue = Queue::with_download_source(
            "id".into(), "示例".into(), Store(dir.path().into()), move |_| {
                match opens.fetch_add(1, Ordering::SeqCst) {
                    0 => Ok((&b"old"[..], Some(3))),
                    1 => Ok((&b""[..], Some(u64::MAX))),
                    _ => Err(io::Error::new(io::ErrorKind::UnexpectedEof, "fixture\u{1b}")),
                }
            },
        );
        let request = Request::download("/源", "同名".into(), path.clone(), Some(42)).unwrap();
        queue.enqueue(vec![request; 2]).unwrap();
        let paused = idle(&queue);
        assert!(paused[1].conflict);
        assert_eq!(paused[1].progress.total, Some(u64::MAX));
        queue.resolve(&paused[1].id, policy, false).unwrap();
        let rows = idle(&queue);
        let failed = &rows[1];
        assert_eq!(failed.phase, Phase::Failed);
        assert!(failed.retryable && !failed.conflict);
        assert_eq!(failed.reason, "无法读取远程文件");
        assert_eq!((failed.progress.total, failed.progress.percent), (None, None));
        assert_eq!(fs::read(path).unwrap(), b"old");
        assert!(!dir.path().join("同名 (1)").exists());
        let events = db.audit().read().unwrap().events;
        assert_eq!(events.len(), 2);
        assert!(events.iter().any(|e| !e.success && e.size_bytes.is_none()));
    }
}

#[test]
fn explicit_truncation_is_not_clean_eof_even_for_an_empty_unknown_source() {
    struct Tail(bool);
    impl Read for Tail {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            if self.0 { Err(io::ErrorKind::UnexpectedEof.into()) } else { Ok(0) }
        }
    }
    let dir = tempdir().unwrap();
    let out = tempdir().unwrap();
    let queue = Queue::with_download_source(
        "id".into(), "示例".into(), Store(dir.path().into()), |path| {
            let (bytes, size, truncated) = match path {
                "/源/空" => (0, None, true),
                "/源/零" => (0, Some(0), true),
                "/源/半" => (65536, None, true),
                "/源/满" => (65537, Some(65537), true),
                "/源/整" => (0, None, false),
                _ => return Err(io::ErrorKind::InvalidInput.into()),
            };
            Ok((io::repeat(0xff).take(bytes).chain(Tail(truncated)), size))
        },
    );
    let requests = ["空", "零", "半", "满", "整"].map(|name| {
        Request::download("/源", name.into(), out.path().join(name), Some(9)).unwrap()
    });
    queue.enqueue(requests.into()).unwrap();
    let rows = idle(&queue);
    for (row, n) in rows[..4].iter().zip([0, 0, 65536, 65537]) {
        assert_eq!(row.phase, Phase::Failed);
        assert_eq!(row.progress.bytes, n);
        assert!(!out.path().join(&row.destination).exists());
    }
    assert_eq!(rows[4].phase, Phase::Completed);
    assert_eq!(fs::metadata(out.path().join("整")).unwrap().len(), 0);
    assert_eq!(fs::read_dir(out.path()).unwrap().count(), 1);
}

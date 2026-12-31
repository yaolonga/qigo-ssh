//! Synthetic listing records and injected download streams. No SSH connection.
use ops_ssh::{
    transfer::{snapshot, Download, Phase, Policy, Queue, Request, Snapshot},
    Store,
};
use std::{
    fs,
    io::{self, Read},
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};
use tempfile::tempdir;

fn idle(queue: &Queue) -> Snapshot {
    let start = Instant::now();
    while queue.active() {
        assert!(start.elapsed() < Duration::from_secs(10), "queue did not stop");
        std::thread::sleep(Duration::from_millis(2));
    }
    snapshot(std::slice::from_ref(queue))
}

#[test]
fn each_download_must_be_an_object_even_after_a_valid_record() {
    for item in [r#"["另一个",1]"#, r#"["另一个",null]"#, r#"["另一个"]"#, "[]", "null"] {
        let batch = format!(r#"[{{"name":"先前"}},{item}]"#);
        assert!(serde_json::from_str::<Vec<Download>>(&batch).is_err(), "{item}");
        let value: serde_json::Value = serde_json::from_str(&batch).unwrap();
        assert!(serde_json::from_value::<Vec<Download>>(value).is_err());
    }
}

#[test]
fn owned_and_streamed_records_preserve_optional_sizes_and_literal_names() {
    let name = "\u{1100}\u{1160} 视\u{2800}图 e\u{301} 🧑‍💻";
    let records = serde_json::json!([
        {"name":name}, {"name":name, "size":null}, {"name":name, "size":u64::MAX}
    ]);
    let bytes = serde_json::to_vec(&records).unwrap();
    for items in [
        serde_json::from_value::<Vec<Download>>(records).unwrap(),
        serde_json::from_reader::<_, Vec<Download>>(&bytes[..]).unwrap(),
    ] {
        assert_eq!(items.len(), 3);
        for (item, size) in items.iter().zip([None, None, Some(u64::MAX)]) {
            assert_eq!(item.name, name);
            assert_eq!(item.size, size);
            Request::check_download("/源", &item.name).unwrap();
        }
    }
}

#[test]
fn decoded_basename_is_bounded_even_when_size_arrives_first() {
    let escaped = r"\ud83d\udcc4".repeat(63);
    let decode = |name: &str| {
        serde_json::from_str::<Download>(&format!(r#"{{"size":null,"name":"{name}"}}"#))
    };
    let name = format!("{escaped}文");
    let entry = decode(&name).unwrap();
    assert_eq!(entry.name.len(), 255);
    assert_eq!(entry.name, format!("{}文", "📄".repeat(63)));
    for invalid in [format!("{name}x"), "长".repeat(65536), String::new(), "  ".into(),
                    r"前\u0000后".into(), r"前\u001b后".into(), r"a\u002fb".into()] {
        assert!(decode(&invalid).is_err(), "encoded length {}", invalid.len());
    }
}

#[test]
fn incomplete_or_invalid_second_size_cannot_leave_a_valid_prefix() {
    let max = u64::MAX;
    let records = |size: &str| {
        format!(r#"[{{"name":"同名","size":0}},{{"s\u0069ze":{size},"name":"同名"}}]"#)
    };
    let full = records(&max.to_string());
    let items = serde_json::from_str::<Vec<Download>>(&full).unwrap();
    assert_eq!(items[0].size, Some(0));
    assert_eq!(items[1].size, Some(max));
    let second = full.find("},{").unwrap() + 1;
    for end in second..full.len() {
        assert!(serde_json::from_slice::<Vec<Download>>(&full.as_bytes()[..end]).is_err());
    }
    let overflow = (u128::from(max) + 1).to_string();
    for bad in [&overflow[..], "-18446744073709551616", "-0.0", "1e-999", &"9".repeat(4096),
                r#"null,"size":0"#, r#"0,"size":null"#] {
        assert!(serde_json::from_str::<Vec<Download>>(&records(bad)).is_err());
    }
}

fn assert_rejected_components(names: &[String]) {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let queue = Queue::with_download_source(
        "id".into(), "示例".into(), Store(dir.path().into()), |_| Ok((io::empty(), None)),
    );
    let path = dir.path().join("目标");
    let first = Request::download("/源", "正常".into(), path.clone(), None).unwrap();
    for name in names {
        let remote = format!("/源//{name}/子目录");
        assert!(Request::check_download("/源", name).is_err(), "{name:?}");
        assert!(Request::check_download(&remote, "文件").is_err());
        let local = dir.path().join(name);
        for request in [
            Request::download("/源", name.clone(), path.clone(), None).unwrap(),
            Request::download(&remote, "文件".into(), path.clone(), None).unwrap(),
            Request::download("/源", "文件".into(), local.clone(), None).unwrap(),
            Request::download("/源", "文件".into(), local.join("副本"), None).unwrap(),
            Request::upload("/源", local).unwrap(),
            Request::upload(&remote, path.clone()).unwrap(),
        ] {
            assert!(queue.enqueue(vec![first.clone(), request]).is_err());
            assert!(queue.rows().is_empty() && !queue.active());
        }
    }
    assert!(!path.exists());
    assert!(db.audit().read().unwrap().events.is_empty());
}

#[test]
fn khmer_and_hieroglyph_controls_are_checked_after_json_decoding() {
    let mut names = Vec::new();
    for c in ('\u{17b4}'..='\u{17b5}').chain('\u{13430}'..='\u{1343f}') {
        let mut units = [0; 2];
        let escaped: String = c.encode_utf16(&mut units).iter()
            .map(|unit| format!(r"\u{unit:04x}")).collect();
        let json = format!(r#"{{"name":"前{escaped}后"}}"#);
        let item: Download = serde_json::from_str(&json).unwrap();
        assert_eq!(item.name, format!("前{c}后"));
        names.push(item.name);
    }
    assert_rejected_components(&names);
    for c in ['\u{17b3}', '\u{17b6}', '\u{1342f}', '\u{13440}'] {
        assert!(Request::check_download("/源", &format!("前{c}后")).is_ok());
    }
}

#[test]
fn blank_fillers_alone_cannot_form_a_path_component() {
    let fillers = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{2800}'];
    let mut names = Vec::new();
    for c in fillers {
        names.push(c.to_string());
        names.push(format!(" \u{200c}{c}\u{fe0f}\u{200d}\u{e0100}"));
        let visible = format!("字{c}🧑‍💻");
        assert!(Request::check_download(&format!("/{visible}"), &visible).is_ok());
    }
    names.push(fillers.into_iter().collect());
    assert_rejected_components(&names);
}

#[test]
fn repeated_downloads_recheck_size_on_overwrite_and_keep_the_first_file() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let opens = AtomicUsize::new(0);
    let open = move |path: &str| {
        let (data, size) = match (path, opens.fetch_add(1, Ordering::SeqCst)) {
            ("/源/同名", 0) => (&b"old"[..], 3),
            ("/源/同名", 1) => (&b""[..], 0), // Pauses for confirmation before reading.
            ("/源/同名", 2) => (&b""[..], u64::MAX),
            ("/源/同名", 3) => (&b"x"[..], 0),
            ("/源/空文件", 4) => (&b""[..], 0),
            _ => return Err(io::ErrorKind::InvalidInput.into()),
        };
        Ok((data, Some(size)))
    };
    let queue = Queue::with_download_source("id".into(), "示例".into(), Store(dir.path().into()), open);
    let requests = ["同名", "同名", "同名", "空文件"].map(|name| {
        Request::download("/源", name.into(), dir.path().join(name), Some(42)).unwrap()
    });
    assert_eq!(queue.enqueue(requests.into()), Ok(4));
    let paused = idle(&queue);
    assert!(paused.rows[1].conflict);
    assert_eq!(paused.rows[1].progress.total, Some(0));
    queue.resolve(&paused.rows[1].id, Policy::Overwrite, true).unwrap();
    let done = idle(&queue);
    for (row, size) in done.rows[1..3].iter().zip([u64::MAX, 0]) {
        assert_eq!(row.phase, Phase::Failed);
        assert_eq!(row.progress.total, Some(size));
        assert_eq!(row.progress.bytes, 0);
        assert!(row.retryable);
    }
    assert_eq!(done.rows[3].phase, Phase::Completed);
    assert_eq!((done.progress.bytes, done.progress.percent), (3, Some(100)));
    assert_eq!(fs::read(dir.path().join("同名")).unwrap(), b"old");
    assert_eq!(fs::read(dir.path().join("空文件")).unwrap(), b"");
    let events = db.audit().read().unwrap().events;
    assert_eq!(events.len(), 4);
    assert!(events.iter().any(|e| !e.success && e.size_bytes == Some(u64::MAX)));
    assert!(events.iter().all(|e| e.size_bytes != Some(42)));
}

#[test]
fn partial_room_in_the_last_chunk_never_credits_part_of_an_overrun() {
    let dir = tempdir().unwrap();
    let out = dir.path().join("out");
    fs::create_dir(&out).unwrap();
    // The first read ends inside a UTF-8 character. The second has four bytes,
    // including a NUL and a non-UTF-8 byte, and must be accepted as a whole.
    let prefix = &b"\xe6\x96"[..];
    let tail = &b"\x87\0\xff\x1b"[..];
    let queue = Queue::with_download_source(
        "id".into(), "示例".into(), Store(dir.path().into()), move |path| {
            let size = match path {
                "/源/多" => 5,
                "/源/少" => 7,
                "/源/整" => 6,
                _ => return Err(io::ErrorKind::InvalidInput.into()),
            };
            Ok((prefix.chain(tail), Some(size)))
        },
    );
    let requests = ["多", "少", "整"].map(|name| {
        Request::download("/源", name.into(), out.join(name), None).unwrap()
    });
    assert_eq!(queue.enqueue(requests.into()), Ok(3));
    let done = idle(&queue);
    for (row, written) in done.rows[..2].iter().zip([2, 6]) {
        assert_eq!(row.phase, Phase::Failed);
        assert_eq!(row.progress.bytes, written);
        assert!(!out.join(&row.destination).exists());
    }
    assert_eq!(done.rows[2].phase, Phase::Completed);
    assert_eq!(done.progress.bytes, 6);
    assert_eq!(fs::read(out.join("整")).unwrap(), [prefix, tail].concat());
    assert_eq!(fs::read_dir(out).unwrap().count(), 1);
}

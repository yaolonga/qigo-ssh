//! Synthetic JSON listings and a download-only queue. No SSH transport.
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

fn rejected(result: serde_json::Result<Vec<Download>>) {
    let error = result.err().expect("accepted invalid listing").to_string();
    assert!(!error.contains("fixture") && !error.contains(['\u{202e}', '\x1b', '\n']));
    assert!(error.len() < 256, "diagnostic length {}", error.len());
}

#[test]
fn unknown_keys_and_wrong_string_types_never_echo_listing_text() {
    for text in ["fixture\u{202e}\x1b\n".to_owned(), format!("fixture{}", "界".repeat(65536))] {
        for item in [
            serde_json::json!({ "name": "文", (text.clone()): null }),
            serde_json::json!({ "name": "文", "size": text }),
            serde_json::json!(text),
        ] {
            let batch = serde_json::json!([{ "name": "文" }, item]);
            let bytes = serde_json::to_vec(&batch).unwrap();
            rejected(serde_json::from_slice(&bytes));
            rejected(serde_json::from_reader(&bytes[..]));
            rejected(serde_json::from_value(batch));
        }
    }
}

#[test]
fn invalid_basename_stops_before_requesting_the_next_field() {
    // A later read error must not mask an already invalid field.
    struct Broken;
    impl Read for Broken {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::ErrorKind::UnexpectedEof.into())
        }
    }
    let name = format!("{}文", r"\ud83d\udcc4".repeat(63));
    for (extra, invalid) in [("", false), ("x", true)] {
        let prefix = format!(r#"[{{"name":"{name}{extra}","size":"#);
        let error = serde_json::from_reader::<_, Vec<Download>>(prefix.as_bytes().chain(Broken))
            .err().unwrap();
        assert_eq!(error.is_data(), invalid);
        assert_eq!(error.is_io(), !invalid);
    }
}

#[test]
fn streamed_size_limits_preserve_duplicate_items_but_never_duplicate_keys() {
    let records = |size: &str| format!(
        r#"[{{"name":"📄","size":0}},{{"na\u006de":"\ud83d\udcc4","s\u0069ze":{size}}}]"#
    );
    let max = u64::MAX.to_string();
    let bytes = records(&max);
    let items: Vec<Download> = serde_json::from_reader(bytes.as_bytes()).unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].name, items[1].name);
    assert_eq!((items[0].size, items[1].size), (Some(0), Some(u64::MAX)));
    let overflow = (u128::from(u64::MAX) + 1).to_string();
    for bad in [&*overflow, "-0", "-1", "-1e400", "0.0", "1e0", r#"null,"size":0"#,
                r#"0,"name":"📄""#, r#"0,"size":null"#] {
        rejected(serde_json::from_reader(records(bad).as_bytes()));
    }
    // EOF inside the final value or either closing delimiter stays distinguishable.
    for end in bytes.find(&max).unwrap()..bytes.len() {
        let error = serde_json::from_reader::<_, Vec<Download>>(&bytes.as_bytes()[..end])
            .err().unwrap();
        assert!(error.is_eof(), "offset {end}");
    }
}

#[test]
fn retry_waiting_behind_a_duplicate_cannot_revive_a_stale_listing_size() {
    let root = tempdir().unwrap();
    let out = tempdir().unwrap();
    let db = Store(root.path().into());
    let opens = AtomicUsize::new(0);
    let queue = Queue::with_download_source(
        "id".into(), "示例".into(), Store(root.path().into()), move |_| {
            match opens.fetch_add(1, Ordering::SeqCst) {
                0 => Ok((&b"\xff"[..], Some(2))), // short
                1 => Ok((&b""[..], Some(0))),     // empty file
                2 => Ok((&b"x"[..], Some(1))),    // conflict
                3 => Err(io::ErrorKind::UnexpectedEof.into()),
                _ => Ok((&b""[..], None)),
            }
        },
    );
    let path = out.path().join("文📄");
    let request = Request::download("/源", "文📄".into(), path.clone(), Some(u64::MAX)).unwrap();
    queue.enqueue(vec![request; 3]).unwrap();
    let initial = idle(&queue);
    let failed = &initial.rows[0];
    assert_eq!(failed.phase, Phase::Failed);
    assert_eq!((failed.progress.bytes, failed.progress.total), (1, Some(2)));
    assert_eq!(initial.rows[1].phase, Phase::Completed);
    let conflict = &initial.rows[2];
    assert!(conflict.conflict);

    queue.retry(&failed.id).unwrap();
    let waiting = idle(&queue);
    let retry = &waiting.rows[2];
    assert_ne!(retry.id, failed.id);
    assert_eq!(retry.phase, Phase::Waiting);
    assert_eq!((retry.progress.total, waiting.progress.total), (None, None));
    queue.resolve(&conflict.id, Policy::Skip, true).unwrap();
    let retried = idle(&queue);
    assert_eq!(retried.rows[2].phase, Phase::Failed);
    assert_eq!(retried.rows[2].progress.total, None);
    let events = db.audit().read().unwrap().events;
    assert_eq!(events.len(), 4);
    assert_eq!(events[0].size_bytes, None);
    assert!(!events.iter().any(|e| e.size_bytes == Some(u64::MAX)));

    queue.retry(&retry.id).unwrap();
    let reopened = idle(&queue);
    assert!(reopened.rows[2].conflict);
    queue.resolve(&reopened.rows[2].id, Policy::Rename, false).unwrap();
    let done = idle(&queue);
    assert_eq!(done.rows[2].phase, Phase::Completed);
    assert_eq!(done.rows[2].progress.total, Some(0));
    assert_eq!(fs::metadata(path).unwrap().len(), 0);
    assert_eq!(fs::metadata(out.path().join("文📄 (1)")).unwrap().len(), 0);
    assert_eq!(fs::read_dir(out.path()).unwrap().count(), 2);
}

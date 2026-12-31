//! Synthetic listings and streams only. No SSH transport.
use ops_ssh::{
    transfer::{Download, Phase, Queue, Request},
    Store,
};
use std::{
    fs, io,
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};
use tempfile::tempdir;

#[test]
fn failed_first_open_expires_only_unverified_sizes() {
    let root = tempdir().unwrap();
    let out = tempdir().unwrap();
    let db = Store(root.path().into());
    let attempts = AtomicUsize::new(0);
    let queue = Queue::with_download_source(
        "id".into(), "模拟".into(), Store(root.path().into()), move |_| {
            match attempts.fetch_add(1, Ordering::SeqCst) {
                0 | 1 => Err(io::Error::new(io::ErrorKind::UnexpectedEof,
                    format!("模拟\x1b\u{202e}\n{}", "字".repeat(65536)))),
                2 => Ok((io::empty(), Some(u64::MAX))),
                _ => Ok((io::empty(), None)),
            }
        },
    );
    let name = "文".repeat(85);
    let requests = [0, u64::MAX, 0, u64::MAX].map(|hint| {
        Request::download("/源", name.clone(), out.path().join("目标"), Some(hint)).unwrap()
    });
    queue.enqueue(requests.into()).unwrap();
    let start = Instant::now();
    while queue.active() {
        assert!(start.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(2));
    }
    let rows = queue.rows();
    assert_eq!(rows.len(), 4);
    for row in &rows[..2] {
        assert_eq!(row.phase, Phase::Failed);
        assert_eq!(row.reason, "无法读取远程文件");
        assert_eq!((row.progress.total, row.progress.percent), (None, None));
    }
    assert_eq!((rows[2].phase, rows[2].progress.total), (Phase::Failed, Some(u64::MAX)));
    assert_eq!((rows[3].phase, rows[3].progress.total), (Phase::Completed, Some(0)));
    assert_eq!(fs::metadata(out.path().join("目标")).unwrap().len(), 0);
    assert_eq!(fs::read_dir(out.path()).unwrap().count(), 1);
    let events = db.audit().read().unwrap().events;
    assert_eq!(events.len(), 4);
    assert_eq!(events.iter().filter(|e| !e.success && e.size_bytes.is_none()).count(), 2);
    assert!(events.iter().any(|e| !e.success && e.size_bytes == Some(u64::MAX)));
    assert!(events.iter().any(|e| e.success && e.size_bytes == Some(0)));
}

#[test]
fn repeated_records_reject_a_bad_size_or_split_surrogate_in_the_last_name() {
    let name = "字".repeat(83) + "ab";
    let wire = |size: &str, suffix: &str| format!(
        r#"[{{"name":"{name}📄","size":0}},{{"size":{size},"name":"{name}\ud83d\udcc4{suffix}"}}]"#
    );
    let max = u64::MAX.to_string();
    let valid = wire(&max, "");
    let entries: Vec<Download> = serde_json::from_reader(valid.as_bytes()).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].name.len(), 255);
    assert_eq!(entries[0].name, entries[1].name);
    assert_eq!((entries[0].size, entries[1].size), (Some(0), Some(u64::MAX)));
    for bad in [wire(&max, "x"), wire("18446744073709551616", ""), wire("-18446744073709551616", "")] {
        assert!(serde_json::from_reader::<_, Vec<Download>>(bad.as_bytes()).is_err());
    }
    let offset = valid.find(r"\ud83d").unwrap();
    for end in offset..offset + 12 {
        assert!(serde_json::from_reader::<_, Vec<Download>>(&valid.as_bytes()[..end]).is_err());
    }
}

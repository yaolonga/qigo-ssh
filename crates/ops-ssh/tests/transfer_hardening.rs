//! Synthetic readers and temporary files only. No SSH session or network.
use ops_ssh::{
    transfer::{snapshot, Phase, Policy, Progress, Queue, Request, Row},
    Store,
};
use std::{
    fs,
    io::{self, Read},
    path::PathBuf,
    sync::mpsc::{self, Sender},
    time::{Duration, Instant},
};
use tempfile::{tempdir, TempDir};

const REMOTE: &str = "/样例 目录/每日 备份";
const TIMEOUT: Duration = Duration::from_secs(10);

struct Fixture {
    root: TempDir,
    queue: Queue,
}

impl Fixture {
    fn with<R: Read>(
        open: impl Fn(&str) -> io::Result<(R, Option<u64>)> + Send + Sync + 'static,
    ) -> Self {
        let root = tempdir().unwrap();
        fs::create_dir(root.path().join("本地 副本")).unwrap();
        let queue = Queue::with_download_source(
            "test".into(), "测试节点".into(), Store(root.path().into()), open,
        );
        Self { root, queue }
    }

    fn sample() -> Self {
        Self::with(|_| Ok((&b"data"[..], Some(4))))
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.path().join("本地 副本").join(name)
    }

    fn request(&self, name: &str, size: Option<u64>) -> Request {
        Request::download(REMOTE, name.into(), self.path(name), size).unwrap()
    }

    fn idle(&self) -> Vec<Row> {
        let start = Instant::now();
        while self.queue.active() {
            assert!(start.elapsed() < TIMEOUT, "queue did not become idle");
            std::thread::sleep(Duration::from_millis(2));
        }
        self.queue.rows()
    }

    fn progress(&self) -> Progress {
        snapshot(std::slice::from_ref(&self.queue)).progress
    }
}

#[test]
fn byte_counts_survive_overruns_but_only_commits_reach_100_percent() {
    for (bytes, total, percent) in [
        (0, Some(0), Some(0)),
        (7, Some(0), Some(0)),
        (7, None, None),
        (2, Some(3), Some(66)),
        (3, Some(3), Some(99)),
        (4, Some(3), Some(99)),
        (u64::MAX, Some(1), Some(99)),
        (u64::MAX, Some(u64::MAX), Some(99)),
    ] {
        let p = Progress::new(bytes, total, 0, false);
        assert_eq!((p.bytes, p.total, p.percent, p.speed), (bytes, total, percent, 0));
        let done = Progress::new(bytes, total, 123, true);
        assert_eq!((done.bytes, done.total, done.percent, done.speed),
                   (bytes, Some(bytes), Some(100), 0));
    }
}

#[test]
fn empty_file_moves_from_zero_to_committed_without_losing_unicode_or_spaces() {
    let f = Fixture::with(|path| {
        assert_eq!(path, "/样例 目录/每日 备份/空  文件 🦀 e\u{301}.txt");
        Ok((io::empty(), Some(0)))
    });
    let target = f.path("另 存为 🦀.txt");
    fs::write(&target, b"old").unwrap();
    let request = Request::download(
        REMOTE, "空  文件 🦀 e\u{301}.txt".into(), target.clone(), Some(50),
    ).unwrap();
    let q = &f.queue;
    q.enqueue(vec![request]).unwrap();
    let waiting = &f.idle()[0];
    assert!(waiting.conflict && waiting.cancellable && !waiting.retryable);
    assert_eq!(waiting.phase, Phase::Waiting);
    assert_eq!(waiting.progress.total, Some(0));
    assert_eq!((waiting.progress.percent, f.progress().percent), (Some(0), Some(0)));
    assert_eq!(fs::read(&target).unwrap(), b"old");
    q.resolve(&waiting.id, Policy::Overwrite, false).unwrap();
    let done = &f.idle()[0];
    assert_eq!(done.phase, Phase::Completed);
    assert!(!done.cancellable && !done.retryable && !done.conflict);
    assert_eq!(done.name, "空  文件 🦀 e\u{301}.txt");
    assert_eq!(done.destination, "另 存为 🦀.txt");
    assert_eq!(fs::metadata(target).unwrap().len(), 0);
    for p in [done.progress.clone(), f.progress()] {
        assert_eq!((p.bytes, p.total, p.percent, p.speed), (0, Some(0), Some(100), 0));
    }
    assert!(q.cancel(&done.id).is_err());
    assert!(q.retry(&done.id).is_err());
    assert!(q.resolve(&done.id, Policy::Skip, true).is_err());
    assert!(!serde_json::to_string(done).unwrap().contains("本地 副本"));
}

#[test]
fn repeated_requests_keep_their_ids_and_conflicts_but_queue_clones_count_once() {
    let f = Fixture::sample();
    let q = &f.queue;
    let item = f.request("同 名.txt", Some(4));
    assert_eq!(q.enqueue(vec![item.clone(); 3]), Ok(3));
    q.enqueue(vec![item]).unwrap();
    let rows = f.idle();
    let ids: std::collections::HashSet<_> = rows.iter().map(|r| &r.id).collect();
    assert_eq!(ids.len(), 4);
    assert_eq!(rows[0].phase, Phase::Completed);
    assert!(rows[1].conflict && !rows[2].conflict && !rows[3].conflict);
    let view = snapshot(&[q.clone(), q.clone()]);
    assert_eq!(view.rows.len(), 4);
    assert_eq!((view.progress.bytes, view.progress.total, view.progress.percent),
               (4, Some(16), Some(25)));
    q.resolve(&rows[1].id, Policy::Rename, true).unwrap();
    let rows = f.idle();
    for (row, name) in rows.iter().zip(["同 名.txt", "同 名 (1).txt", "同 名 (2).txt"]) {
        assert_eq!(row.phase, Phase::Completed);
        assert_eq!(row.destination, name);
        assert_eq!(fs::read(f.path(name)).unwrap(), b"data");
    }
    assert!(rows[3].conflict);
    q.cancel(&rows[3].id).unwrap();
    let cancelled = &f.idle()[3];
    assert_eq!(cancelled.phase, Phase::Cancelled);
    assert!(!cancelled.conflict && !cancelled.cancellable && !cancelled.retryable);
    assert!(q.resolve(&cancelled.id, Policy::Overwrite, true).is_err());
    assert_eq!((f.progress().bytes, f.progress().percent), (12, Some(100)));
}

#[test]
fn short_read_fails_then_retry_goes_last_and_requires_fresh_consent() {
    let f = Fixture::with(|_| Ok((&b"abc"[..], Some(8))));
    let q = &f.queue;
    for name in ["one", "two"] {
        fs::write(f.path(name), b"old").unwrap();
    }
    q.enqueue(vec![f.request("one", None), f.request("two", Some(8))]).unwrap();
    let first = f.idle()[0].id.clone();
    q.resolve(&first, Policy::Overwrite, false).unwrap();
    let rows = f.idle();
    let failed = &rows[0];
    assert_eq!(failed.phase, Phase::Failed);
    assert!(failed.retryable && !failed.cancellable && !failed.conflict);
    let p = &failed.progress;
    assert_eq!((p.bytes, p.total, p.percent, p.speed), (3, Some(8), Some(37), 0));
    assert_eq!((f.progress().bytes, f.progress().total), (0, Some(8)));
    assert!(rows[1].conflict);
    assert!(q.cancel(&first).is_err());
    q.retry(&first).unwrap();
    assert!(!q.contains(&first));
    assert!(q.retry(&first).is_err());
    let rows = f.idle();
    assert_eq!(rows[0].name, "two");
    let retry = &rows[1];
    assert_ne!(retry.id, first);
    assert!(retry.reason.is_empty() && !retry.conflict && retry.cancellable);
    assert_eq!((retry.progress.bytes, retry.progress.total, retry.progress.speed), (0, None, 0));
    assert_eq!(f.progress().percent, None);
    q.resolve(&rows[0].id, Policy::Skip, true).unwrap();
    let rows = f.idle();
    assert!(rows[1].conflict);
    assert_eq!(rows[0].phase, Phase::Cancelled);
    assert!(rows[0].reason.contains("跳过"));
    q.resolve(&retry.id, Policy::Overwrite, false).unwrap();
    assert_eq!(f.idle()[1].phase, Phase::Failed);
    q.disconnect();
    assert!(!q.rows()[1].retryable);
    assert!(q.retry(&retry.id).is_err());
    assert!(q.enqueue(vec![f.request("three", None)]).is_err());
    assert_eq!(fs::read(f.path("one")).unwrap(), b"old");
    assert_eq!(fs::read(f.path("two")).unwrap(), b"old");
    assert_eq!((f.progress().bytes, f.progress().percent), (0, Some(0)));
    assert!(!q.clear(false));
    assert!(q.clear(true));
}

// Signal only after the first chunk has reached the temporary file. The test
// decides exactly when the next read returns an error, without timing a race.
struct PausedRead {
    first: bool,
    blocked: Sender<Sender<()>>,
}

fn pause(blocked: &Sender<Sender<()>>) {
    let (release, wait) = mpsc::channel();
    blocked.send(release).unwrap();
    wait.recv_timeout(TIMEOUT).unwrap();
}

impl Read for PausedRead {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.first {
            self.first = false;
            let n = buf.len().min(4096);
            buf[..n].fill(b'p');
            return Ok(n);
        }
        pause(&self.blocked);
        Err(io::Error::other("fixture read failure"))
    }
}

#[test]
fn zero_speed_while_opening_then_failure_keeps_diagnostics_private() {
    let (blocked, entered) = mpsc::channel();
    let f = Fixture::with(move |_| -> io::Result<(io::Empty, Option<u64>)> {
        pause(&blocked);
        Err(io::Error::other("fixture details"))
    });
    let q = &f.queue;
    q.enqueue(vec![f.request("slow", Some(8))]).unwrap();
    let release = entered.recv_timeout(TIMEOUT).unwrap();
    let row = &q.rows()[0];
    assert_eq!(row.phase, Phase::Running);
    assert!(row.cancellable && !row.retryable);
    assert_eq!((row.progress.bytes, row.progress.percent, row.progress.speed), (0, Some(0), 0));
    assert_eq!(f.progress().speed, 0);
    release.send(()).unwrap();
    let failed = &f.idle()[0];
    assert_eq!(failed.phase, Phase::Failed);
    assert_eq!(failed.reason, "无法读取远程文件");
    assert_eq!((failed.progress.bytes, failed.progress.speed), (0, 0));
    assert!(!f.path("slow").exists());
}

#[test]
fn cancellation_stops_speed_immediately_and_wins_over_late_read_failure() {
    let (blocked, entered) = mpsc::channel();
    let f = Fixture::with(move |_| {
        Ok((PausedRead { first: true, blocked: blocked.clone() }, None))
    });
    let q = &f.queue;
    q.enqueue(vec![f.request("slow", Some(0)), f.request("queued", Some(4))]).unwrap();
    let release = entered.recv_timeout(TIMEOUT).unwrap();
    let rows = q.rows();
    let running = &rows[0];
    assert_eq!(running.phase, Phase::Running);
    assert_eq!((running.progress.bytes, running.progress.total), (4096, None));
    assert!(running.progress.speed > 0);
    assert_eq!(f.progress().percent, None);
    q.cancel(&running.id).unwrap();
    assert!(q.cancel(&running.id).is_err());
    assert!(q.retry(&running.id).is_err());
    let stopping = &q.rows()[0];
    assert_eq!(stopping.phase, Phase::Running);
    assert!(!stopping.cancellable && stopping.reason.contains("正在中止"));
    assert_eq!((stopping.progress.speed, f.progress().speed), (0, 0));
    q.disconnect();
    q.disconnect();
    assert_eq!(q.rows()[1].phase, Phase::Cancelled);
    release.send(()).unwrap();
    let rows = f.idle();
    assert!(rows.iter().all(|r| r.phase == Phase::Cancelled && !r.retryable && !r.cancellable));
    assert_eq!(rows[0].reason, "用户取消");
    assert_eq!(rows[1].reason, "连接已断开");
    assert_eq!((rows[0].progress.bytes, rows[0].progress.percent), (4096, None));
    assert_eq!((f.progress().bytes, f.progress().total, f.progress().percent), (0, Some(0), Some(0)));
    assert_eq!(fs::read_dir(f.path("")).unwrap().count(), 0);
    let events = Store(f.root.path().into()).audit().read().unwrap().events;
    assert_eq!(events.len(), 2);
    assert!(events.iter().all(|e| e.action == "cancelDownload" && !e.success && e.size_bytes.is_none()));
}

#[test]
fn unknown_size_supersedes_listing_and_success_settles_actual_bytes() {
    let f = Fixture::with(|_| Ok((&b"larger than the hint"[..], None)));
    let q = &f.queue;
    fs::write(f.path("file"), b"old").unwrap();
    q.enqueue(vec![f.request("file", Some(1))]).unwrap();
    let conflict = &f.idle()[0];
    assert!(conflict.conflict);
    assert_eq!((conflict.progress.total, conflict.progress.percent), (None, None));
    assert_eq!(f.progress().total, None);
    q.resolve(&conflict.id, Policy::Rename, false).unwrap();
    let row = &f.idle()[0];
    let n = b"larger than the hint".len() as u64;
    assert_eq!(row.phase, Phase::Completed);
    assert_eq!((row.progress.bytes, row.progress.total, row.progress.percent), (n, Some(n), Some(100)));
    assert_eq!(fs::read(f.path("file (1)")).unwrap(), b"larger than the hint");
}

#[test]
fn remote_limits_count_utf8_bytes_in_the_joined_path_and_the_basename() {
    let f = Fixture::sample();
    let dir = format!("/{}", "目".repeat(1364));
    assert_eq!(dir.len() + "/é".len(), 4096);
    assert!(Request::check_download(&dir, "é").is_ok());
    assert!(Request::check_download(&dir, "éx").is_err());
    assert!(Request::upload(&dir, f.path("éx")).is_err());
    assert!(Request::check_download(&"x".repeat(4097), "a").is_err());
    let name = "名".repeat(85);
    assert!(Request::check_download(REMOTE, &name).is_ok());
    assert!(Request::upload(REMOTE, f.path(&name)).is_ok());
    let long = format!("{name}a");
    assert!(Request::check_download(REMOTE, &long).is_err());
    assert!(Request::upload(REMOTE, f.path(&long)).is_err());
    assert!(Request::download(REMOTE, "ok".into(), f.path(&long), None).is_err());
    for unsafe_name in ["../ 文档", "目录/文件", "目录\\文件", "x\0y", "a\nb"] {
        assert!(Request::check_download(REMOTE, unsafe_name).is_err());
    }
}

#[test]
fn oversized_local_parent_or_upload_staging_path_rejects_the_whole_batch() {
    let f = Fixture::sample();
    let q = &f.queue;
    let valid = f.request("ok", Some(4));
    let local = |length: usize| {
        let base = f.path("");
        let padding = length - base.join("x").join("a").as_os_str().len() + 1;
        let path = base.join("x".repeat(padding)).join("a");
        assert_eq!(path.as_os_str().len(), length);
        path
    };
    let dir = "/a".repeat(2023);
    let longer = format!("{dir}b");
    for bad in [
        Request::download(REMOTE, "file".into(), local(4097), None).unwrap(),
        Request::upload(REMOTE, local(4097)).unwrap(),
        Request::upload(&longer, f.path("a")).unwrap(),
        Request::download(REMOTE, "file".into(), f.path("a\0b").join("c"), None).unwrap(),
    ] {
        assert!(q.enqueue(vec![valid.clone(), bad]).is_err());
        assert!(q.rows().is_empty() && !q.active());
        assert!(!f.path("ok").exists());
    }
    assert!(Store(f.root.path().into()).audit().read().unwrap().events.is_empty());
    // Pause before executing the boundary paths. No OS path-length assumptions.
    fs::write(f.path("ok"), b"old").unwrap();
    assert_eq!(q.enqueue(vec![
        valid,
        Request::download(REMOTE, "file".into(), local(4096), None).unwrap(),
        Request::upload(&dir, f.path("a")).unwrap(),
    ]), Ok(3));
    let rows = f.idle();
    assert!(rows[0].conflict);
    assert!(rows.iter().all(|r| r.phase == Phase::Waiting));
    q.disconnect();
    assert!(f.idle().iter().all(|r| r.phase == Phase::Cancelled));
}

#[test]
fn batch_limits_and_distinct_queues_with_equal_labels_are_independent() {
    let f = Fixture::sample();
    let other = Fixture::sample();
    let item = f.request("repeat", Some(u64::MAX));
    let q = &f.queue;
    assert!(q.enqueue(vec![]).is_err());
    assert!(q.enqueue(vec![item.clone(); 1001]).is_err());
    assert!(!q.active() && q.rows().is_empty());
    fs::write(f.path("repeat"), b"old").unwrap();
    assert_eq!(q.enqueue(vec![item; 1000]), Ok(1000));
    let rows = f.idle();
    assert_eq!(rows.len(), 1000);
    assert!(rows[0].conflict && rows.iter().skip(1).all(|r| !r.conflict));
    other.queue.enqueue(vec![other.request("repeat", Some(4))]).unwrap();
    assert_eq!(other.idle()[0].phase, Phase::Completed);
    let view = snapshot(&[q.clone(), other.queue.clone(), q.clone()]);
    assert_eq!(view.rows.len(), 1001);
    assert_eq!((view.progress.bytes, view.progress.total, view.progress.percent),
               (4, Some(u64::MAX), Some(0)));
}

//! Only synthetic transfer rows, an injected reader and isolated temporary files.
use ops_ssh::{
    transfer::{snapshot, Direction, Phase, Policy, Progress, Queue, Request, Row, Snapshot},
    Store,
};
use std::{
    fs,
    path::PathBuf,
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant},
};
use tempfile::{tempdir, TempDir};

const DIR: &str = "/资料  归档/..历史/🧑‍💻";
const DATA: &[u8] = b"abc";

struct Fixture {
    root: TempDir,
    queue: Queue,
    opened: Receiver<String>,
}

impl Fixture {
    fn new(size: u64) -> Self {
        let root = tempdir().unwrap();
        fs::create_dir(root.path().join("副本  e\u{301}")).unwrap();
        let (tx, opened) = mpsc::channel();
        let queue = Queue::with_download_source(
            "local".into(), "模拟传输".into(), Store(root.path().into()), move |path| {
                tx.send(path.to_owned()).unwrap();
                Ok((DATA, Some(size)))
            },
        );
        Self { root, queue, opened }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.path().join("副本  e\u{301}").join(name)
    }

    fn download(&self, name: &str) -> Request {
        Request::download(DIR, name.into(), self.path(name), None).unwrap()
    }

    fn idle(&self) -> Snapshot {
        let start = Instant::now();
        while self.queue.active() {
            assert!(start.elapsed() < Duration::from_secs(10), "queue did not stop");
            std::thread::sleep(Duration::from_millis(2));
        }
        snapshot(std::slice::from_ref(&self.queue))
    }

    fn reject_batch(&self, request: Request) {
        assert!(self.queue.enqueue(vec![self.download("first"), request]).is_err());
        assert!(!self.queue.active() && self.queue.rows().is_empty());
        assert!(self.opened.try_recv().is_err());
        assert!(!self.path("first").exists());
        assert!(Store(self.root.path().into()).audit().read().unwrap().events.is_empty());
    }
}

#[test]
fn normalized_directory_suffix_never_silently_selects_a_file() {
    let f = Fixture::new(3);
    fs::write(f.path("原件"), b"old").unwrap();
    for suffix in ["原件/", "原件/.", "原件//.//"] {
        f.reject_batch(Request::download(DIR, "source".into(), f.path(suffix), None).unwrap());
        f.reject_batch(Request::upload(DIR, f.path(suffix)).unwrap());
    }
    assert_eq!(fs::read(f.path("原件")).unwrap(), b"old");
}

#[test]
fn hidden_direction_and_line_controls_reject_the_batch_before_open() {
    let f = Fixture::new(3);
    for c in ['\u{061c}', '\u{200f}', '\u{2028}', '\u{2029}', '\u{202e}', '\u{2066}',
              '\u{2069}', '\u{200b}', '\u{2060}', '\u{feff}'] {
        let name = format!("报告{c}.txt");
        f.reject_batch(Request::download(DIR, name.clone(), f.path("copy"), None).unwrap());
        f.reject_batch(Request::download(DIR, "src".into(), f.path(&name), None).unwrap());
        f.reject_batch(Request::upload(DIR, f.path(&name)).unwrap());
        let dir = format!("{DIR}/.{c}.");
        f.reject_batch(Request::download(&dir, "src".into(), f.path("copy"), None).unwrap());
        f.reject_batch(Request::upload(&dir, f.path("src")).unwrap());
        f.reject_batch(Request::download(DIR, "src".into(), f.path(&name).join("copy"), None).unwrap());
    }
}

#[test]
fn unicode_and_repeated_separators_do_not_mask_parent_components() {
    let f = Fixture::new(3);
    for tail in ["//../归档", "/./..//副本", "/子  目录/..", "/..\\目标"] {
        let dir = format!("{DIR}{tail}");
        assert!(Request::check_download(&dir, "ok").is_err());
        assert!(Request::upload(&dir, f.path("ok")).is_err());
    }
    for path in ["子  目录//../副本", "🦀/./..//目标", "甲/乙/../../丙"] {
        assert!(Request::download(DIR, "ok".into(), f.path(path), None).is_err());
        assert!(Request::upload(DIR, f.path(path)).is_err());
    }
}

#[test]
fn punctuation_and_unicode_are_literal_across_conflict_and_rename() {
    let f = Fixture::new(3);
    let stem = " ..报告  🧑‍💻 e\u{301} $() [#],&' +%2e%2e.tar";
    let name = format!("{stem}.gz");
    let renamed = format!("{stem} (1).gz");
    fs::write(f.path(&name), b"old").unwrap();
    f.queue.enqueue(vec![f.download(&name)]).unwrap();
    let waiting = f.idle();
    assert!(waiting.rows[0].conflict);
    f.queue.resolve(&waiting.rows[0].id, Policy::Rename, false).unwrap();
    let view = f.idle();
    let row = &view.rows[0];
    assert_eq!(row.phase, Phase::Completed);
    assert_eq!((&row.name, &row.destination), (&name, &renamed));
    assert_eq!(f.opened.try_iter().collect::<Vec<_>>(), vec![format!("{DIR}/{name}"); 2]);
    assert_eq!(fs::read(f.path(&name)).unwrap(), b"old");
    assert_eq!(fs::read(f.path(&renamed)).unwrap(), DATA);
    let events = Store(f.root.path().into()).audit().read().unwrap().events;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].file_name.as_deref(), Some(name.as_str()));
}

#[test]
fn rename_suffix_obeys_utf8_byte_limit_without_truncating_or_overwriting() {
    let f = Fixture::new(3);
    for extra in ["", "x"] {
        let stem = format!("{}{extra}", "名".repeat(83));
        let name = format!("{stem}.z");
        let renamed = format!("{stem} (1).z");
        assert_eq!(renamed.len(), 255 + extra.len());
        fs::write(f.path(&name), b"old").unwrap();
        f.queue.enqueue(vec![f.download(&name)]).unwrap();
        let waiting = f.idle();
        let last = waiting.rows.last().unwrap();
        assert!(last.conflict);
        f.queue.resolve(&last.id, Policy::Rename, false).unwrap();
        let view = f.idle();
        let row = view.rows.last().unwrap();
        if extra.is_empty() {
            assert_eq!(row.phase, Phase::Completed);
            assert_eq!(row.destination, renamed);
            assert_eq!(fs::read(f.path(&renamed)).unwrap(), DATA);
        } else {
            assert_eq!(row.phase, Phase::Failed);
            assert_eq!(row.progress.bytes, 0);
            assert_eq!(row.destination, name);
        }
        assert_eq!(fs::read(f.path(&name)).unwrap(), b"old");
    }
    assert_eq!(fs::read_dir(f.path("")).unwrap().count(), 3);
}

#[test]
fn inconsistent_zero_and_max_lengths_never_replace_an_existing_target() {
    for (size, written) in [(0, 0), (u64::MAX, 3)] {
        let f = Fixture::new(size);
        fs::write(f.path("copy"), b"old").unwrap();
        let request = Request::download(DIR, "src".into(), f.path("copy"), Some(3)).unwrap();
        f.queue.enqueue(vec![request]).unwrap();
        let waiting = f.idle();
        assert_eq!(waiting.progress.total, Some(size));
        f.queue.resolve(&waiting.rows[0].id, Policy::Overwrite, false).unwrap();
        let view = f.idle();
        let row = &view.rows[0];
        assert_eq!(row.phase, Phase::Failed);
        assert_eq!((row.progress.bytes, row.progress.total), (written, Some(size)));
        assert_eq!((row.progress.percent, row.progress.speed), (Some(0), 0));
        assert_eq!((view.progress.bytes, view.eta_seconds()), (0, None));
        assert_eq!(fs::read(f.path("copy")).unwrap(), b"old");
        assert_eq!(fs::read_dir(f.path("")).unwrap().count(), 1);
    }
}

fn row(phase: Phase, bytes: u64, total: Option<u64>, speed: u64) -> Row {
    Row {
        id: "sample".into(), session_id: "local".into(), server_name: "模拟传输".into(),
        direction: Direction::Download, name: "src".into(), destination: "copy".into(),
        phase, reason: String::new(), conflict: false, cancellable: false, retryable: false,
        progress: Progress::new(bytes, total, speed, phase == Phase::Completed),
    }
}

#[test]
fn file_eta_distinguishes_unknown_stopped_and_awaiting_commit() {
    for (bytes, total, speed, eta) in [
        (1, None, u64::MAX, None),
        (0, Some(1), 0, None),
        (0, Some(0), 0, Some(0)),
        (9, Some(9), 0, Some(0)),
        (u64::MAX, Some(1), 0, Some(0)),
        (1, Some(10), 3, Some(3)),
        (1, Some(11), 3, Some(4)),
        (u64::MAX - 1, Some(u64::MAX), u64::MAX, Some(1)),
        (0, Some(u64::MAX), u64::MAX - 1, Some(2)),
        (0, Some(u64::MAX), 1, Some(u64::MAX)),
    ] {
        let p = Progress::new(bytes, total, speed, false);
        assert_eq!(p.eta_seconds(), eta, "{p:?}");
    }
    let settled = Progress::new(3, None, 4, true);
    assert_eq!(settled.eta_seconds(), Some(0));
    assert_eq!(serde_json::to_value(settled).unwrap(), serde_json::json!({
        "bytes": 3, "total": 3, "percent": 100, "speed": 0
    }));
}

#[test]
fn percent_changes_at_exact_integer_thresholds_near_u64_max() {
    for percent in 1..=99u8 {
        let threshold = (u128::from(u64::MAX) * u128::from(percent)).div_ceil(100) as u64;
        let at = |n| Progress::new(n, Some(u64::MAX), 0, false).percent;
        assert_eq!(at(threshold - 1), Some(percent - 1));
        assert_eq!(at(threshold), Some(percent));
    }
}

#[test]
fn excess_and_zero_length_bytes_never_advance_another_job_or_reduce_its_eta() {
    let view = Snapshot::from_rows(vec![
        row(Phase::Running, 1000, Some(1), 3),
        row(Phase::Running, 10, Some(0), 0),
        row(Phase::Waiting, 0, Some(1), 0),
        row(Phase::Waiting, 0, Some(1), 0),
        row(Phase::Failed, 7, None, 0),
        row(Phase::Cancelled, 1, Some(u64::MAX), 0),
    ]);
    assert_eq!((view.progress.bytes, view.progress.total), (1010, Some(3)));
    assert_eq!(view.progress.percent, Some(33));
    assert_eq!(view.eta_seconds(), Some(1)); // ceil((1 + 1) / 3), once for the queue
}

#[test]
fn queue_eta_sums_wide_remainders_before_division_and_handles_rate_saturation() {
    let max = u64::MAX;
    let mut conflict = row(Phase::Waiting, 0, Some(max), 0);
    conflict.conflict = true;
    let view = Snapshot::from_rows(vec![
        row(Phase::Completed, max, Some(max), 0),
        row(Phase::Running, 1, Some(max), 1),
        conflict,
    ]);
    assert_eq!((view.progress.bytes, view.progress.total), (max, Some(max)));
    assert_eq!(view.progress.percent, Some(33));
    assert_eq!(view.eta_seconds(), Some(2 * u128::from(max) - 1));

    let fast = Snapshot::from_rows(vec![
        row(Phase::Running, 1, Some(max), max),
        row(Phase::Running, 1, Some(max), max),
    ]);
    assert_eq!(fast.progress.speed, max);
    assert_eq!(fast.eta_seconds(), Some(2));
    assert_eq!(fast.progress.percent, Some(0));
}

#[test]
fn queue_eta_requires_pending_work_known_sizes_and_a_live_rate() {
    let running = row(Phase::Running, 3, Some(3), 1);
    let unknown = Snapshot::from_rows(vec![running.clone(), row(Phase::Waiting, 0, None, 0)]);
    assert_eq!((unknown.progress.percent, unknown.eta_seconds()), (None, None));
    let committing = Snapshot::from_rows(vec![running, row(Phase::Waiting, 0, Some(0), 0)]);
    assert_eq!((committing.progress.percent, committing.eta_seconds()), (Some(99), Some(0)));
    for rows in [
        vec![],
        vec![row(Phase::Waiting, 0, Some(0), 0)],
        vec![row(Phase::Running, 1, Some(2), 0)],
        vec![row(Phase::Completed, 0, Some(0), 0)],
    ] {
        assert_eq!(Snapshot::from_rows(rows).eta_seconds(), None);
    }
}

use super::*;
use files::{plan, Plan};
use std::{fs, io::{self, Read, Write}, sync::atomic::{AtomicBool, AtomicUsize, Ordering}, time::Duration};

fn wait(mut ready: impl FnMut() -> bool) {
    let start = Instant::now();
    while !ready() {
        assert!(start.elapsed() < Duration::from_secs(5), "transfer condition timed out");
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn queue(dir: &tempfile::TempDir, run: impl Fn(&Request, Option<Policy>, &Control) -> Result<Outcome>
    + Send + Sync + 'static) -> Queue {
    Queue::with_executor("test-session".into(), "测试节点".into(), Store(dir.path().into()).audit(), Box::new(run))
}

fn download(dir: &tempfile::TempDir, name: &str) -> Request {
    Request::download("/fixtures", name.into(), dir.path().join(name), Some(8)).unwrap()
}

fn save_queue(dir: &tempfile::TempDir) -> Queue {
    let db = Store(dir.path().into());
    queue(dir, move |r, p, c| files::save(&db, r, p, c, &mut &b"new data"[..], Some(8)))
}

fn idle(q: &Queue) -> Vec<Row> {
    wait(|| !q.active());
    q.rows()
}

#[test]
fn upload_size_expires_on_reopen_but_not_when_skipping_the_conflict() {
    for policy in [Policy::Skip, Policy::Overwrite, Policy::Rename] {
        let dir = tempfile::tempdir().unwrap();
        let q = queue(&dir, |_, policy, control| {
            if policy.is_some() { return Err("模拟重新打开失败".into()); }
            control.inspected(Some(0));
            Ok(Outcome::Conflict)
        });
        let mut request = Request::upload("/fixtures", dir.path().join("源")).unwrap();
        request.estimate = Some(u64::MAX);
        q.enqueue(vec![request]).unwrap();
        let paused = idle(&q);
        assert_eq!(paused[0].progress.total, Some(0));
        q.resolve(&paused[0].id, policy, false).unwrap();
        let rows = idle(&q);
        let (phase, size) = match policy {
            Policy::Skip => (Phase::Cancelled, Some(0)),
            _ => (Phase::Failed, None),
        };
        assert_eq!((rows[0].phase, rows[0].progress.total), (phase, size));
        let events = Store(dir.path().into()).audit().read().unwrap().events;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].size_bytes, size);
    }
}

#[test]
fn upload_open_failure_discards_the_initial_metadata_before_audit() {
    let dir = tempfile::tempdir().unwrap();
    let q = queue(&dir, |_, _, _| Err("模拟打开失败".into()));
    let mut request = Request::upload("/fixtures", dir.path().join("源")).unwrap();
    request.estimate = Some(u64::MAX);
    q.enqueue(vec![request]).unwrap();
    let rows = idle(&q);
    assert_eq!((rows[0].phase, rows[0].progress.total), (Phase::Failed, None));
    let events = Store(dir.path().into()).audit().read().unwrap().events;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].size_bytes, None);
}

#[test]
fn retry_after_upload_failure_does_not_audit_the_original_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let attempts = AtomicUsize::new(0);
    let q = queue(&dir, move |_, _, control| {
        if attempts.fetch_add(1, Ordering::SeqCst) == 0 {
            control.inspected(Some(0));
            return Err("模拟关闭失败".into());
        }
        Err("模拟源文件已消失".into())
    });
    let mut request = Request::upload("/fixtures", dir.path().join("源")).unwrap();
    request.estimate = Some(u64::MAX);
    q.enqueue(vec![request]).unwrap();
    let first = idle(&q);
    q.retry(&first[0].id).unwrap();
    let retry = idle(&q);
    assert_eq!(retry[0].phase, Phase::Failed);
    let events = Store(dir.path().into()).audit().read().unwrap().events;
    assert_eq!(events.len(), 2);
    assert_eq!((events[1].size_bytes, events[0].size_bytes), (Some(0), None));
    assert_eq!(retry[0].progress.total, None);
}

#[test]
fn fifo_across_batches_cancels_waiting_and_allows_clear_only_after_completion() {
    let dir = tempfile::tempdir().unwrap();
    let order = Arc::new(Mutex::new(Vec::new()));
    let release = Arc::new(AtomicBool::new(false));
    let (calls, gate) = (order.clone(), release.clone());
    let q = queue(&dir, move |r, _, c| {
        calls.lock().unwrap().push(r.name.clone());
        c.lock().bytes = 4;
        wait(|| gate.load(Ordering::SeqCst));
        c.commit()?;
        Ok(Outcome::Done(8))
    });
    assert_eq!(q.enqueue(vec![download(&dir,"a"),download(&dir,"b")]), Ok(2));
    wait(|| !order.lock().unwrap().is_empty());
    q.enqueue(vec![download(&dir,"c")]).unwrap();
    q.clear(true);
    let rows = q.rows();
    assert_eq!(rows.iter().map(|r| r.phase).collect::<Vec<_>>(), [Phase::Running,Phase::Waiting,Phase::Waiting]);
    q.cancel(&rows[1].id).unwrap();
    assert!(q.cancel(&rows[1].id).is_err());
    assert_eq!(*order.lock().unwrap(), ["a"]);
    wait(|| snapshot(std::slice::from_ref(&q)).progress.percent == Some(25));
    release.store(true, Ordering::SeqCst);
    assert_eq!(idle(&q).iter().map(|r| r.phase).collect::<Vec<_>>(),
        [Phase::Completed,Phase::Cancelled,Phase::Completed]);
    assert_eq!(*order.lock().unwrap(), ["a","c"]);
    assert_eq!(snapshot(std::slice::from_ref(&q)).progress.percent, Some(100));
    q.clear(false);
    assert_eq!(q.rows()[0].name, "b");
    q.clear(true);
    assert!(q.rows().is_empty());
}

struct SlowSource { read: bool, release: Arc<AtomicBool> }
impl Read for SlowSource {
    fn read(&mut self, data: &mut [u8]) -> io::Result<usize> {
        if self.read {
            wait(|| self.release.load(Ordering::SeqCst));
            data[..4].copy_from_slice(b"data");
        } else {
            self.read = true;
            data[..4].copy_from_slice(b"new ");
        }
        Ok(4)
    }
}

#[test]
fn cancel_mid_copy_interrupts_next_write_and_temp_is_removed_without_clobber() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("existing");
    fs::write(&path, b"old").unwrap();
    let db = Store(dir.path().into());
    let release = Arc::new(AtomicBool::new(false));
    let gate = release.clone();
    let q = queue(&dir, move |r, p, c| {
        let mut source = SlowSource { read: false, release: gate.clone() };
        files::save(&db, r, p, c, &mut source, Some(8))
    });
    q.enqueue(vec![download(&dir,"existing")]).unwrap();
    let id = idle(&q)[0].id.clone();
    q.resolve(&id, Policy::Overwrite, false).unwrap();
    wait(|| q.rows()[0].progress.bytes == 4);
    assert!(q.rows()[0].progress.speed > 0);
    q.cancel(&id).unwrap();
    release.store(true, Ordering::SeqCst);
    let row = &idle(&q)[0];
    assert_eq!((row.phase, row.progress.bytes), (Phase::Cancelled,4));
    assert_eq!(fs::read(path).unwrap(), b"old");
    assert!(!fs::read_dir(dir.path()).unwrap().any(|f| f.unwrap().path().extension().is_some_and(|x| x=="part")));
}

#[test]
fn disconnect_marks_running_and_waiting_and_does_not_retain_credentials_or_paths() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("sample.txt");
    fs::write(&source, b"private fixture body").unwrap();
    let q = queue(&dir, |_, _, c| {
        c.lock().part = Some(".harbor-fixture.part".into());
        c.lock().size = Some(20);
        wait(|| c.check().is_err());
        Err("simulated close error".into())
    });
    q.enqueue(vec![Request::upload("/fixtures", source).unwrap(), download(&dir,"second")]).unwrap();
    wait(|| q.rows()[0].phase == Phase::Running);
    q.disconnect();
    q.disconnect();
    let rows = idle(&q);
    assert!(rows.iter().all(|r| r.phase == Phase::Cancelled && r.reason.contains("连接已断开")));
    assert!(rows[0].reason.contains(".harbor-fixture.part"));
    assert!(q.enqueue(vec![download(&dir,"third")]).is_err());
    assert!(q.retry(&rows[0].id).is_err());
    let events = Store(dir.path().into()).audit().read().unwrap().events;
    assert_eq!(events.len(), 2);
    assert!(events.iter().any(|e| e.action == "cancelUpload" && e.size_bytes == Some(20)));
    assert!(events.iter().any(|e| e.action == "cancelDownload" && e.size_bytes.is_none()));
    for e in &events {
        assert_eq!(e.server_name.as_deref(), Some("测试节点"));
        assert!(!e.success && e.server_id.is_none() && e.category == "sftp");
    }
    let raw = serde_json::to_string(&events).unwrap();
    for bad in ["private fixture body", "simulated", "test-session", "/fixtures", ".part", dir.path().to_str().unwrap()] {
        assert!(!raw.contains(bad));
    }
    assert!(q.clear(true));
}

#[test]
fn failure_retry_is_fresh_and_success_failure_are_audited_once_per_attempt() {
    let dir = tempfile::tempdir().unwrap();
    let attempts = AtomicUsize::new(0);
    let q = queue(&dir, move |_, p, c| {
        match attempts.fetch_add(1, Ordering::SeqCst) {
            0 | 2 => { assert!(p.is_none()); return Ok(Outcome::Conflict); }
            1 => {
                assert_eq!(p, Some(Policy::Overwrite));
                c.lock().bytes = 3;
                c.lock().size = Some(8);
                return Err("模拟写入中断".into());
            }
            _ => assert_eq!(p, Some(Policy::Rename)),
        }
        c.commit()?;
        Ok(Outcome::Done(8))
    });
    q.enqueue(vec![download(&dir,"report.txt")]).unwrap();
    let id = idle(&q)[0].id.clone();
    q.resolve(&id, Policy::Overwrite, true).unwrap();
    assert!(idle(&q)[0].retryable);
    q.retry(&id).unwrap();
    let retry = &idle(&q)[0];
    assert!(retry.conflict && retry.progress.bytes == 0);
    assert!(q.resolve(&id, Policy::Overwrite, true).is_err());
    q.resolve(&retry.id, Policy::Rename, false).unwrap();
    assert_eq!(idle(&q)[0].phase, Phase::Completed);
    let log = Store(dir.path().into()).audit().read().unwrap();
    assert_eq!(log.events.len(), 2);
    assert!(log.events[0].success && !log.events[1].success);
    for e in &log.events {
        assert_eq!(e.action, "download");
        assert_eq!(e.size_bytes, Some(8));
        assert_eq!(e.file_name.as_deref(), Some("report.txt"));
        assert!(e.server_id.is_none());
    }
    assert!(!fs::read_to_string(log.path).unwrap().contains("模拟写入中断"));
}

#[test]
fn no_overwrite_before_confirmation_and_skip_all_only_affects_conflicts_in_that_batch() {
    let dir = tempfile::tempdir().unwrap();
    for name in ["one","two","next"] { fs::write(dir.path().join(name), b"old").unwrap(); }
    let q = save_queue(&dir);
    q.enqueue(["one","new","two"].map(|n| download(&dir,n)).to_vec()).unwrap();
    q.enqueue(vec![download(&dir,"next")]).unwrap();
    let rows = idle(&q);
    assert!(rows[0].conflict && !rows[1].conflict);
    assert_eq!(fs::read(dir.path().join("one")).unwrap(), b"old");
    assert!(!dir.path().join("new").exists());
    q.resolve(&rows[0].id, Policy::Skip, true).unwrap();
    let rows = idle(&q);
    for i in [0,2] {
        assert_eq!(rows[i].phase, Phase::Cancelled);
        assert!(rows[i].reason.contains("跳过"));
        assert_eq!(fs::read(dir.path().join(&rows[i].name)).unwrap(), b"old");
    }
    assert_eq!(fs::read(dir.path().join("new")).unwrap(), b"new data");
    assert!(rows[3].conflict);
    q.disconnect();
    let last = &idle(&q)[3];
    assert!(!last.conflict && last.reason.contains("断开"));
}

#[test]
fn overwrite_all_requires_regular_targets_and_rename_skips_existing_suffixes() {
    let dir = tempfile::tempdir().unwrap();
    let q = save_queue(&dir);
    for name in ["a.txt","b.txt","a (1).txt",".hidden"] { fs::write(dir.path().join(name), b"old").unwrap(); }
    q.enqueue(vec![download(&dir,"a.txt"),download(&dir,"b.txt")]).unwrap();
    q.resolve(&idle(&q)[0].id, Policy::Overwrite, true).unwrap();
    assert!(idle(&q).iter().all(|r| r.phase == Phase::Completed));
    for name in ["a.txt","b.txt"] { assert_eq!(fs::read(dir.path().join(name)).unwrap(), b"new data"); }
    q.enqueue(vec![download(&dir,"a.txt"),download(&dir,".hidden")]).unwrap();
    q.resolve(&idle(&q)[2].id, Policy::Rename, true).unwrap();
    let rows = idle(&q);
    assert_eq!(rows[2].destination, "a (2).txt");
    assert_eq!(rows[3].destination, ".hidden (1)");
    assert_eq!(fs::read(dir.path().join("a (1).txt")).unwrap(), b"old");
    assert_eq!(fs::read(dir.path().join("a (2).txt")).unwrap(), b"new data");
    assert_eq!(fs::read(dir.path().join(".hidden")).unwrap(), b"old");
}

#[test]
fn rename_checks_the_thousandth_suffix_but_never_the_next_one() {
    for last_free in [true, false] {
        let mut checks = 0;
        let result = plan("文件.tar.gz", Some(Policy::Rename), &Control::default(), |name| {
            checks += 1;
            Ok(!last_free || name != "文件.tar (1000).gz")
        });
        assert_eq!(checks, 1001); // Original plus exactly 1,000 alternatives.
        if last_free {
            assert_eq!(result, Ok(Plan::Write { name: "文件.tar (1000).gz".into(), overwrite: false }));
        } else {
            assert!(result.is_err());
        }
    }
}

#[test]
fn fourth_suffix_digit_must_fit_before_checking_the_last_candidate() {
    for extra in ["", "x"] {
        let stem = format!("{}{extra}", "📄".repeat(61));
        let last = format!("{stem} (1000).txt");
        assert_eq!(last.len(), 255 + extra.len());
        let mut checked = 0;
        let result = plan(&format!("{stem}.txt"), Some(Policy::Rename), &Control::default(), |name| {
            assert!(name.len() <= 255);
            checked += 1;
            Ok(name != last)
        });
        if extra.is_empty() {
            assert_eq!(checked, 1001);
            assert_eq!(result, Ok(Plan::Write { name: last, overwrite: false }));
        } else {
            assert_eq!(checked, 1000); // Original and suffixes 1..=999 only.
            assert!(result.is_err());
        }
    }
}

#[test]
fn conflict_policy_does_not_enable_overwrite_on_a_missing_target() {
    let c = Control::default();
    assert_eq!(plan("a", Some(Policy::Overwrite), &c, |_| Ok(false)).unwrap(),
        Plan::Write { name: "a".into(), overwrite: false });
    assert!(plan("a", Some(Policy::Overwrite), &c, |_| Err("权限不足".into())).is_err());
    assert_eq!(plan("a", None, &c, |_| Ok(true)).unwrap(), Plan::Stop(Outcome::Conflict));
}

#[test]
fn commit_already_started_cannot_be_relabelled_cancelled() {
    let dir = tempfile::tempdir().unwrap();
    let release = Arc::new(AtomicBool::new(false));
    let gate = release.clone();
    let q = queue(&dir, move |_, _, c| {
        c.commit()?;
        wait(|| gate.load(Ordering::SeqCst));
        Ok(Outcome::Done(0))
    });
    q.enqueue(vec![download(&dir,"empty")]).unwrap();
    wait(|| !q.rows()[0].cancellable);
    assert!(q.cancel(&q.rows()[0].id).is_err());
    q.disconnect();
    release.store(true, Ordering::SeqCst);
    let row = &idle(&q)[0];
    assert_eq!(row.phase, Phase::Completed);
    assert_eq!(row.progress.percent, Some(100));
    assert_eq!(row.progress.total, Some(0));
}

#[test]
fn zero_unknown_large_and_partial_progress_are_bounded() {
    assert_eq!(Progress::new(0,Some(0),0,false).percent, Some(0));
    assert_eq!(Progress::new(0,Some(0),0,true).percent, Some(100));
    assert_eq!(Progress::new(42,None,20,false).percent, None);
    assert_eq!(Progress::new(u64::MAX,Some(u64::MAX),0,false).percent, Some(99));
    assert_eq!(Progress::new(7,Some(8),0,false).percent, Some(87));
    let dir = tempfile::tempdir().unwrap();
    let q = queue(&dir, |_,_,_| Ok(Outcome::Conflict));
    let mut r = download(&dir,"unknown");
    r.estimate = None;
    q.enqueue(vec![r,download(&dir,"known")]).unwrap();
    assert_eq!(idle(&q)[0].progress.percent, None);
    assert_eq!(snapshot(&[q]).progress.total, None);
}

#[test]
fn short_writes_unknown_lengths_and_changed_source_sizes() {
    #[derive(Default)]
    struct Short(Vec<u8>);
    impl Write for Short {
        fn write(&mut self, s: &[u8]) -> io::Result<usize> { self.0.write(&s[..s.len().min(3)]) }
        fn flush(&mut self) -> io::Result<()> { Ok(()) }
    }
    let mut out = Short::default();
    let c = Control::default();
    assert_eq!(files::copy(&mut &b"abcdefgh"[..], &mut out, None, &c), Ok(8));
    assert_eq!(out.0, b"abcdefgh");
    assert_eq!(c.lock().bytes, 8);
    for n in [3,5] {
        assert!(files::copy(&mut &b"data"[..], &mut io::sink(), Some(n), &Control::default()).is_err());
    }
}

#[test]
fn invalid_io_counts_never_advance_the_meter() {
    struct BadReader;
    impl Read for BadReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> { Ok(buf.len() + 1) }
    }
    struct BadWriter(usize);
    impl Write for BadWriter {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> { Ok(self.0) }
        fn flush(&mut self) -> io::Result<()> { Ok(()) }
    }
    let c = Control::default();
    let mut out = Vec::new();
    assert!(files::copy(&mut BadReader, &mut out, None, &c).is_err());
    assert!(out.is_empty());
    assert_eq!(c.lock().bytes, 0);
    for count in [0, 4, usize::MAX] {
        let c = Control::default();
        assert!(files::copy(&mut &b"abc"[..], &mut BadWriter(count), None, &c).is_err());
        assert_eq!(c.lock().bytes, 0);
    }
}

#[test]
fn traversal_absolute_components_control_characters_and_unsafe_names_are_rejected() {
    for name in [".","..","../file","/absolute","nested/file","other\\name","C:other","bad\n",""] {
        assert!(Request::check_download("/home", name).is_err());
    }
    for dir in ["/home/../etc","../home","bad\\dir","bad\r"] {
        assert!(Request::check_download(dir,"file").is_err());
    }
    let root = tempfile::tempdir().unwrap();
    assert!(Request::upload(".",root.path().join("a/../file")).is_err());
    assert!(Request::upload(".",PathBuf::from("relative")).is_err());
    assert!(Request::check_download("/","资料 1.txt").is_ok());
}

#[test]
fn all_app_data_targets_blocked_before_prompt_even_if_absent_or_case_varies() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    fs::create_dir(dir.path().join("metrics-history")).unwrap();
    for file in ["servers.json","SNIPPETS.json","forwards.json","metrics-settings.json","settings.json","SETTINGS.JSON",
        "audit.jsonl","audit.jsonl.1","AUDIT.lock","metrics-history/history.json"] {
        let path = dir.path().join(file);
        let request = Request::download("/fixtures","data".into(),path.clone(),None).unwrap();
        assert!(files::save(&db,&request,Some(Policy::Overwrite),&Control::default(),
            &mut &b"new"[..],None).unwrap_err().contains("不能下载"));
        assert!(!path.exists());
    }
    let outside = tempfile::tempdir().unwrap();
    assert!(files::protect(&db,&outside.path().join("servers.json")).is_ok());
    assert!(files::protect(&db,&outside.path().join("settings.json")).is_ok());
    let settings = dir.path().join("settings.json");
    fs::write(&settings, b"{}").unwrap();
    let request = Request::download("/fixtures","data".into(),settings.clone(),None).unwrap();
    assert!(files::save(&db,&request,Some(Policy::Overwrite),&Control::default(),
        &mut &b"new"[..],None).unwrap_err().contains("不能下载"));
    assert_eq!(fs::read(settings).unwrap(), b"{}");
}

#[cfg(unix)]
#[test]
fn alias_to_data_root_and_local_symlinks_never_bypass_protection() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().join("data"));
    fs::create_dir(&db.0).unwrap();
    fs::write(db.file(), b"original").unwrap();
    symlink(&db.0, dir.path().join("alias")).unwrap();
    for name in ["servers.json","audit.jsonl","metrics-settings.json","settings.json"] {
        assert!(files::protect(&db,&dir.path().join("alias").join(name)).is_err());
    }
    symlink(db.file(),dir.path().join("link")).unwrap();
    assert!(files::open_source(&dir.path().join("link")).is_err());
    for name in ["link","data"] {
        assert!(files::save(&db,&download(&dir,name),Some(Policy::Overwrite),&Control::default(),
            &mut &b"new"[..],None).is_err());
    }
    assert_eq!(fs::read(db.file()).unwrap(), b"original");
}

#[test]
fn unknown_stat_supersedes_zero_listing_hint_then_records_verified_byte_count() {
    let dir = tempfile::tempdir().unwrap();
    let release = Arc::new(AtomicBool::new(false));
    let gate = release.clone();
    let q = queue(&dir, move |_,_,c| {
        c.inspected(None);
        c.lock().bytes = 5;
        wait(|| gate.load(Ordering::SeqCst));
        c.commit()?;
        Ok(Outcome::Done(5))
    });
    let mut r = download(&dir, "mock");
    r.estimate = Some(0);
    q.enqueue(vec![r]).unwrap();
    wait(|| q.rows()[0].progress.bytes == 5);
    assert_eq!(snapshot(std::slice::from_ref(&q)).progress.percent, None);
    assert_eq!(q.rows()[0].progress.total, None);
    release.store(true, Ordering::SeqCst);
    assert_eq!(idle(&q)[0].progress.total, Some(5));
    assert_eq!(Store(dir.path().into()).audit().read().unwrap().events[0].size_bytes, Some(5));
}

#[test]
fn new_local_target_appearing_mid_download_is_never_clobbered() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let request = download(&dir, "race");
    let dest = request.local.clone();
    let control = Control::default();
    struct Appears(PathBuf);
    impl Read for Appears {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            fs::write(&self.0, b"other")?;
            Ok(0)
        }
    }
    let result = files::save(&db, &request, Some(Policy::Overwrite), &control,
        &mut Appears(dest.clone()), Some(0));
    assert!(result.unwrap_err().contains("目标已变化"));
    assert_eq!(fs::read(dest).unwrap(), b"other");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[derive(Default)]
struct MockRemote {
    files: Mutex<std::collections::HashMap<String, Vec<u8>>>,
    late: bool,
}

impl files::UploadTarget for &MockRemote {
    type Writer = Vec<u8>;

    fn exists(&self, path: &str) -> Result<bool> { Ok(self.files.lock().unwrap().contains_key(path)) }

    fn create_exclusive(&self, path: &str) -> Result<Vec<u8>> {
        assert!(path.starts_with("/fixtures/.harbor-") && path.ends_with(".part"));
        assert!(self.files.lock().unwrap().insert(path.into(), Vec::new()).is_none());
        Ok(vec![])
    }

    fn close_and_verify(&self, output: Vec<u8>, path: &str, size: u64) -> Result<()> {
        assert_eq!(output.len() as u64, size);
        let mut files = self.files.lock().unwrap();
        *files.get_mut(path).unwrap() = output;
        if self.late { files.insert("/fixtures/report.txt".into(), b"other".to_vec()); }
        Ok(())
    }

    fn publish(self, from: &str, to: &str, overwrite: bool, control: &Control) -> Result<()> {
        control.commit()?;
        let mut files = self.files.lock().unwrap();
        let data = files.remove(from).unwrap();
        assert_eq!(files.insert(to.into(), data).is_some(), overwrite);
        Ok(())
    }
}

#[test]
fn staged_upload_checks_conflict_before_writing_then_publishes_only_confirmed_destination() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("report.txt");
    fs::write(&source, b"fixture").unwrap();
    let r = Request::upload("/fixtures", source).unwrap();
    let remote = MockRemote::default();
    let dest = "/fixtures/report.txt";
    remote.files.lock().unwrap().insert(dest.into(), b"old".to_vec());
    for (policy, outcome) in [(None, Outcome::Conflict), (Some(Policy::Skip), Outcome::Skipped)] {
        assert_eq!(files::upload(&r, policy, &Control::default(), &remote), Ok(outcome));
        assert_eq!(remote.files.lock().unwrap().len(), 1);
    }
    assert_eq!(files::upload(&r, Some(Policy::Rename), &Control::default(), &remote), Ok(Outcome::Done(7)));
    assert_eq!(remote.files.lock().unwrap()[dest], b"old");
    assert_eq!(remote.files.lock().unwrap()["/fixtures/report (1).txt"], b"fixture");
    assert_eq!(files::upload(&r, Some(Policy::Overwrite), &Control::default(), &remote), Ok(Outcome::Done(7)));
    assert_eq!(remote.files.lock().unwrap()[dest], b"fixture");
    assert_eq!(remote.files.lock().unwrap().len(), 2);
}

#[test]
fn upload_target_appearing_during_copy_keeps_both_original_and_identifiable_part() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("report.txt");
    fs::write(&source, b"fixture").unwrap();
    let remote = Arc::new(MockRemote { late:true, ..Default::default() });
    let transport = remote.clone();
    let q = queue(&dir, move |r,p,c| files::upload(r,p,c,transport.as_ref()));
    q.enqueue(vec![Request::upload("/fixtures",source).unwrap()]).unwrap();
    let row = &idle(&q)[0];
    assert_eq!(row.phase, Phase::Failed);
    let files = remote.files.lock().unwrap();
    assert_eq!(files["/fixtures/report.txt"], b"other");
    let (part, data) = files.iter().find(|(k,_)| k.ends_with(".part")).unwrap();
    assert_eq!(data, b"fixture");
    assert!(row.reason.contains(part.strip_prefix("/fixtures/").unwrap()));
}

#[test]
fn terminal_text_is_utf8_and_never_replaces_a_file_or_writes_to_reserved_locations() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("测试-20261229-123456.txt");
    let sample = "第一行\n\nsecond line";
    db.save_terminal_text(&path, sample).unwrap();
    assert!(db.save_terminal_text(&path, "replacement").is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), sample);
    let history = dir.path().join("metrics-history");
    std::fs::create_dir(&history).unwrap();
    for bad in [history.join("new.txt"),dir.path().join("settings.json"),dir.path().join("new.csv")] {
        assert!(db.save_terminal_text(&bad, sample).is_err());
        assert!(!bad.exists());
    }
}

#[test]
fn terminal_export_rejects_unsafe_names_empty_controls_and_oversize_payloads() {
    assert!(Store::check_terminal_filename("演示 1-20261229-120000.txt").is_ok());
    for bad in ["../demo.txt","a\\b.txt","a\n.txt","a\u{202e}.txt","bad:foo.txt",".txt","test.json"] {
        assert!(Store::check_terminal_filename(bad).is_err());
    }
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = dir.path().join("new.txt");
    for bad in ["", " \n ", "a\x1b[0m", "a\u{202e}b", &"x\n".repeat(10_000), &"x".repeat(1024*1024+1)] {
        assert!(db.save_terminal_text(&path, bad).is_err());
        assert!(!path.exists());
    }
    db.save_terminal_text(&path, &"x".repeat(1024*1024)).unwrap();
}

//! One FIFO per terminal session. A blocked SSH call never holds the queue lock.
//! A closed session can still display outcomes, but cannot keep a transport alive.
mod files;
mod replace;
#[cfg(test)]
mod tests;

use crate::{audit::{Action, AuditLog, Target}, Remote, Result, Store};
use serde::{de, Deserialize, Serialize};
use std::{
    collections::{HashSet, VecDeque},
    io::{self, Read},
    path::PathBuf,
    sync::{Arc, Mutex, MutexGuard},
    time::Instant,
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction { Upload, Download }

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase { Waiting, Running, Completed, Cancelled, Failed }

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Policy { Skip, Overwrite, Rename }

// Only an explicit choice string can authorize overwriting a target. Serde's
// externally tagged enum also accepts an object such as {"overwrite":null}.
impl<'de> Deserialize<'de> for Policy {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Choice;
        impl de::Visitor<'_> for Choice {
            type Value = Policy;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a transfer conflict choice string")
            }

            fn visit_str<E: de::Error>(self, value: &str) -> std::result::Result<Policy, E> {
                match value {
                    "skip" => Ok(Policy::Skip),
                    "overwrite" => Ok(Policy::Overwrite),
                    "rename" => Ok(Policy::Rename),
                    _ => Err(E::custom("无效的传输冲突处理方式")),
                }
            }
        }
        d.deserialize_str(Choice)
    }
}

pub struct Download {
    pub name: String,
    pub size: Option<u64>,
}

// A wrong-type string can be arbitrarily long. Do not let Serde interpolate
// it into a type error. Preserve syntax, EOF and reader errors from the parser.
struct ListingSize(u64);

impl<'de> Deserialize<'de> for ListingSize {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Size;
        impl de::Visitor<'_> for Size {
            type Value = ListingSize;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("an unsigned file size")
            }

            fn visit_u64<E>(self, bytes: u64) -> std::result::Result<ListingSize, E> {
                Ok(ListingSize(bytes))
            }

            fn visit_str<E: de::Error>(self, _: &str) -> std::result::Result<ListingSize, E> {
                Err(E::custom("下载文件大小无效"))
            }
        }
        d.deserialize_any(Size)
    }
}

// A derived struct also accepts positional arrays. Require named fields and
// bound the decoded basename before keeping it in a batch of listing hints.
impl<'de> Deserialize<'de> for Download {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct Entry;
        impl<'de> de::Visitor<'de> for Entry {
            type Value = Download;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a download object")
            }

            fn visit_str<E: de::Error>(self, _: &str) -> std::result::Result<Download, E> {
                Err(E::custom("下载记录必须是对象"))
            }

            fn visit_map<M: de::MapAccess<'de>>(self, mut map: M) -> std::result::Result<Download, M::Error> {
                #[derive(Deserialize)]
                #[serde(transparent)]
                struct Text<'a>(#[serde(borrow)] std::borrow::Cow<'a, str>);

                let (mut name, mut size) = (None, None);
                while let Some(Text(key)) = map.next_key()? {
                    match key.as_ref() {
                        "name" if name.is_none() => {
                            let Text(value) = map.next_value()?;
                            Request::validate_download_path(".", &value).map_err(de::Error::custom)?;
                            name = Some(value.into_owned());
                        }
                        "size" if size.is_none() => {
                            // An explicit null still consumes the only size field.
                            size = Some(map.next_value::<Option<ListingSize>>()?);
                        }
                        _ => return Err(de::Error::custom("下载记录包含未知或重复字段")),
                    }
                }
                let name = name.ok_or_else(|| de::Error::missing_field("name"))?;
                Ok(Download { name, size: size.flatten().map(|s| s.0) })
            }
        }
        d.deserialize_any(Entry)
    }
}

#[derive(Clone)]
pub struct Request {
    direction: Direction,
    directory: String,
    local: PathBuf,
    name: String,
    destination: String,
    // Listing sizes are display hints only. Never use them for audit or validation.
    estimate: Option<u64>,
}

// Win32 recognizes device names even before an extension. Keep this local
// to Windows so ordinary POSIX names retain their literal meaning.
#[cfg(any(windows, test))]
fn invalid_windows_basename(name: &str) -> bool {
    if name.ends_with([' ', '.']) || name.contains(['<', '>', ':', '"', '|', '?', '*']) {
        return true;
    }
    let stem = name.split('.').next().unwrap_or_default().trim_end_matches(' ').to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    let port = stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT"));
    matches!(port, Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"))
}

// Keep joiners, selectors, Hangul fillers and blank Braille in visible names.
// Include reserved Default_Ignorable_Code_Point ranges, leaving supplementary
// variation selectors U+E0100..U+E01EF available within visible names.
fn check_component(text: &str) -> Result<()> {
    if crate::contains_text_controls(text) || text.chars().any(|c| matches!(c,
        '\u{00ad}' | '\u{034f}' | '\u{17b4}'..='\u{17b5}' | '\u{180e}' | '\u{200b}' |
        '\u{2060}'..='\u{2065}' | '\u{206a}'..='\u{206f}' |
        '\u{feff}' | '\u{fff0}'..='\u{fffb}' | '\u{13430}'..='\u{1343f}' |
        '\u{1d173}'..='\u{1d17a}' |
        '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}')) ||
        text.chars().all(|c| c.is_whitespace() || matches!(c,
            '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
            '\u{200c}' | '\u{200d}' | '\u{180b}'..='\u{180d}' | '\u{180f}' |
            '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}')) {
        return Err("传输路径包含控制字符或不可见字符".into());
    }
    Ok(())
}

fn check_remote_text(directory: &str, name: &str) -> Result<()> {
    for part in directory.split('/').filter(|s| !s.is_empty()) { check_component(part)?; }
    check_component(name)
}

impl Request {
    fn check_local_path(&self, renamed: Option<&str>) -> Result<()> {
        const MAX_LOCAL_PATH_BYTES: usize = 4096;
        // Path::file_name strips trailing separators and "/.". Rejoining the
        // normalized basename in save() would silently select a different target.
        let local = self.local.as_os_str().as_encoded_bytes();
        let basename = match self.direction {
            Direction::Upload => &self.name,
            Direction::Download => &self.destination,
        };
        // Keep the selected parent's original byte count when adding a suffix.
        let name = renamed.unwrap_or(basename);
        let fits = local.strip_suffix(basename.as_bytes())
            .is_some_and(|prefix| prefix.len() + name.len() <= MAX_LOCAL_PATH_BYTES);
        if !fits || local.contains(&0) {
            return Err("本地文件路径无效或过长".into());
        }
        #[cfg(windows)]
        if invalid_windows_basename(name) {
            return Err("本地文件名包含 Windows 保留名称或字符".into());
        }
        Ok(())
    }

    fn validate_for_queue(&self) -> Result<()> {
        self.check_local_path(None)?;
        check_remote_text(&self.directory, &self.name)?;
        for part in self.local.components() {
            check_component(&part.as_os_str().to_string_lossy())?;
        }
        if self.direction == Direction::Upload {
            // Even a short final name needs room for the exclusive staging file.
            ops_core::upload_path(&self.directory, ".harbor-00000000-0000-0000-0000-000000000000.part")?;
        }
        Ok(())
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub bytes: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
    pub speed: u64,
}

impl Progress {
    /// Keep the actual byte count even if it outgrows the estimate. Only a
    /// successful commit settles the size and releases the last percent.
    pub fn new(bytes: u64, total: Option<u64>, speed: u64, complete: bool) -> Self {
        Self::from_counts(bytes, bytes.into(), total.map(u128::from), speed, complete)
    }

    fn from_counts(bytes: u64, credited: u128, total: Option<u128>, speed: u64, complete: bool) -> Self {
        if complete {
            return Self { bytes, total: Some(bytes), percent: Some(100), speed: 0 };
        }
        // Both operands of the ratio remain wide even when the wire counters saturate.
        let percent = total.map(|n| if n == 0 { 0 } else { (100 * credited / n).min(99) as u8 });
        let total = total.map(|n| n.min(u64::MAX as u128) as u64);
        Self { bytes, total, percent, speed }
    }

    fn remaining_bytes(&self) -> Option<u64> {
        self.total.map(|n| n.saturating_sub(self.bytes))
    }

    /// Single file ETA at the raw rate. A finished copy can still await commit.
    /// For multiple files use Snapshot::eta_seconds, as totals may be saturated.
    pub fn eta_seconds(&self) -> Option<u64> {
        match self.remaining_bytes()? {
            0 => Some(0),
            _ if self.speed == 0 => None,
            remaining => Some(remaining.div_ceil(self.speed)),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub id: String,
    pub session_id: String,
    pub server_name: String,
    pub direction: Direction,
    pub name: String,
    pub destination: String,
    pub phase: Phase,
    pub reason: String,
    pub conflict: bool,
    pub cancellable: bool,
    pub retryable: bool,
    pub progress: Progress,
}

#[derive(Serialize)]
pub struct Snapshot {
    pub rows: Vec<Row>,
    pub progress: Progress,
}

impl Snapshot {
    /// Build the aggregate from one row per job, before narrowing the totals.
    pub fn from_rows(rows: Vec<Row>) -> Self {
        let (mut bytes, mut speed) = (0u64, 0u64);
        let (mut credited, mut total) = (0u128, Some(0u128));
        let mut completed = false;
        let mut pending = false;
        for row in &rows {
            match row.phase {
                Phase::Failed | Phase::Cancelled => continue,
                Phase::Completed => completed = true,
                _ => pending = true,
            }
            let p = &row.progress;
            // Keep every byte, but never credit one file's overrun to another file.
            bytes = bytes.saturating_add(p.bytes);
            if let Some(size) = p.total { credited += u128::from(p.bytes.min(size)); }
            total = total.zip(p.total).map(|(a, b)| a + u128::from(b));
            if row.phase == Phase::Running { speed = speed.saturating_add(p.speed); }
        }
        let progress = Progress::from_counts(bytes, credited, total, speed, completed && !pending);
        Self { rows, progress }
    }

    /// Raw queue ETA, rounded once after summing each pending file's remainder.
    /// A stopped queue has no estimate, even when only empty files are waiting.
    pub fn eta_seconds(&self) -> Option<u128> {
        let speed = self.progress.speed;
        if speed == 0 { return None; }
        let mut remaining = None;
        for row in &self.rows {
            if matches!(row.phase, Phase::Waiting | Phase::Running) {
                *remaining.get_or_insert(0u128) += u128::from(row.progress.remaining_bytes()?);
            }
        }
        Some(remaining?.div_ceil(u128::from(speed)))
    }
}

pub fn snapshot(queues: &[Queue]) -> Snapshot {
    // Queue clones share one FIFO. Equal filenames in distinct jobs still count.
    let mut seen = HashSet::new();
    let rows: Vec<_> = queues.iter().filter(|q| seen.insert(Arc::as_ptr(&q.0)))
        .flat_map(Queue::rows).collect();
    Snapshot::from_rows(rows)
}

#[derive(Default)]
struct Meter {
    bytes: u64,
    size: Option<u64>,
    inspected: bool,
    started: Option<Instant>,
    destination: Option<String>,
    part: Option<String>,
    cancelled: Option<&'static str>,
    committing: bool,
}

impl Meter {
    fn size_or_hint(&self, hint: Option<u64>) -> Option<u64> {
        if self.inspected { self.size } else { self.size.or(hint) }
    }

    fn speed(&self) -> u64 {
        let Some(started) = self.started else { return 0; };
        // Keep the 100 ms sampling floor without losing precision on large counts.
        let nanos = started.elapsed().as_nanos().max(100_000_000);
        (u128::from(self.bytes) * 1_000_000_000 / nanos).min(u64::MAX as u128) as u64
    }
}

#[derive(Clone, Default)]
struct Control(Arc<Mutex<Meter>>);

impl Control {
    fn lock(&self) -> MutexGuard<'_, Meter> { self.0.lock().unwrap() }

    fn inspected(&self, size: Option<u64>) {
        let mut meter = self.lock();
        meter.inspected = true;
        meter.size = size;
    }

    fn check(&self) -> Result<()> {
        self.lock().cancelled.map_or(Ok(()), |s| Err(s.into()))
    }

    // The commit and cancellation decisions must be mutually exclusive.
    // Do not hold this lock during rename, sync, or any blocking SSH operation.
    fn commit(&self) -> Result<()> {
        let mut m = self.lock();
        if let Some(reason) = m.cancelled { return Err(reason.into()); }
        m.committing = true;
        Ok(())
    }
}

#[derive(Debug, PartialEq)]
enum Outcome { Done(u64), Conflict, Skipped }

struct Job {
    id: String,
    batch: Uuid,
    request: Request,
    control: Control,
    phase: Phase,
    reason: String,
    conflict: bool,
    policy: Option<Policy>,
}

impl Job {
    fn new(batch: Uuid, request: Request) -> Self {
        Self {
            id: Uuid::new_v4().to_string(), batch, request, control: Control::default(),
            phase: Phase::Waiting, reason: String::new(), conflict: false, policy: None,
        }
    }

    fn can_cancel(&self, meter: &Meter) -> bool {
        matches!(self.phase, Phase::Waiting | Phase::Running) &&
            !meter.committing && meter.cancelled.is_none()
    }

    fn row(&self, owner: &Inner, connected: bool) -> Row {
        let m = self.control.lock();
        let cancellable = self.can_cancel(&m);
        let speed = if self.phase == Phase::Running && cancellable { m.speed() } else { 0 };
        let total = m.size_or_hint(self.request.estimate);
        let mut reason = self.reason.clone();
        if self.phase == Phase::Running {
            if let Some(r) = m.cancelled { reason = format!("{r}，正在中止…"); }
            else if m.committing { reason = "正在提交文件".into(); }
        }
        if matches!(self.phase, Phase::Cancelled | Phase::Failed) {
            if let Some(part) = &m.part { reason.push_str(&format!("，远端可能保留 {part}")); }
        }
        Row {
            id: self.id.clone(), session_id: owner.session_id.clone(), server_name: owner.name.clone(),
            direction: self.request.direction, name: self.request.name.clone(),
            destination: m.destination.clone().unwrap_or_else(|| self.request.destination.clone()),
            phase: self.phase, reason, conflict: self.conflict,
            cancellable,
            retryable: connected && self.phase == Phase::Failed,
            progress: Progress::new(m.bytes, total, speed, self.phase == Phase::Completed),
        }
    }

    fn cancel(&mut self, reason: &'static str) -> bool {
        let mut m = self.control.lock();
        if !self.can_cancel(&m) { return false; }
        m.cancelled = Some(reason);
        if self.phase == Phase::Waiting {
            self.phase = Phase::Cancelled;
            self.conflict = false;
            self.reason = reason.into();
        }
        true
    }

    fn finish(&mut self, result: Result<Outcome>) {
        let mut m = self.control.lock();
        if let Some(reason) = m.cancelled {
            self.phase = Phase::Cancelled;
            self.reason = reason.into();
            return;
        }
        match result {
            Ok(Outcome::Done(n)) => {
                self.phase = Phase::Completed;
                m.bytes = n;
                m.size = Some(n);
                m.part = None;
            }
            Ok(Outcome::Skipped) => {
                self.phase = Phase::Cancelled;
                self.reason = "已跳过同名文件".into();
            }
            Ok(Outcome::Conflict) => {
                self.phase = Phase::Waiting;
                self.conflict = true;
            }
            Err(reason) => {
                // A failed open cannot verify the hint. Keep inspected sizes
                // and leave progress intact on a late copy or publish error.
                if m.started.is_none() { self.request.estimate = None; }
                self.phase = Phase::Failed;
                self.reason = reason;
            }
        }
    }

    fn event(&self) -> TransferEvent {
        TransferEvent {
            direction: self.request.direction, phase: self.phase,
            name: self.request.name.clone(),
            size: self.control.lock().size_or_hint(match self.request.direction {
                Direction::Upload => self.request.estimate,
                Direction::Download => None,
            }),
        }
    }
}

struct TransferEvent { direction: Direction, phase: Phase, name: String, size: Option<u64> }

impl TransferEvent {
    fn record(self, queue: &Inner) {
        let action = match (self.direction, self.phase) {
            (Direction::Upload, Phase::Cancelled) => Action::CancelUpload(&self.name, self.size),
            (Direction::Download, Phase::Cancelled) => Action::CancelDownload(&self.name, self.size),
            (Direction::Upload, _) => Action::Upload(&self.name, self.size),
            (Direction::Download, _) => Action::Download(&self.name, self.size),
        };
        queue.audit.record(&Target::named(&queue.name), action, self.phase == Phase::Completed);
    }
}

#[derive(Default)]
struct State {
    jobs: Vec<Job>,
    events: VecDeque<TransferEvent>,
    worker: bool,
    closed: bool,
}

type Execute = dyn Fn(&Request, Option<Policy>, &Control) -> Result<Outcome> + Send + Sync;

struct Inner {
    session_id: String,
    name: String,
    audit: AuditLog,
    execute: Box<Execute>,
    state: Mutex<State>,
}

#[derive(Clone)]
pub struct Queue(Arc<Inner>);

impl Queue {
    pub fn new(session_id: String, name: String, db: Store, remote: &Arc<Mutex<Remote>>) -> Self {
        let conn = Arc::downgrade(remote);
        Self::with_executor(session_id, name, db.audit(), Box::new(move |request, policy, control| {
            let conn = conn.upgrade().ok_or("连接已断开")?;
            let remote = loop {
                control.check()?;
                match conn.try_lock() {
                    Ok(remote) => break remote,
                    Err(std::sync::TryLockError::WouldBlock) =>
                        std::thread::sleep(std::time::Duration::from_millis(25)),
                    Err(_) => return Err("连接异常，请重新连接".into()),
                }
            };
            files::execute(&remote, &db, request, policy, control)
        }))
    }

    fn with_executor(session_id: String, name: String, audit: AuditLog, execute: Box<Execute>) -> Self {
        Self(Arc::new(Inner { session_id, name, audit, execute, state: Mutex::new(State::default()) }))
    }

    /// A download-only queue for an injected reader. Reopen the validated remote
    /// path on each attempt and keep the same local checks, commit and audit as SFTP.
    pub fn with_download_source<R: Read>(
        session_id: String, name: String, db: Store,
        open: impl Fn(&str) -> io::Result<(R, Option<u64>)> + Send + Sync + 'static,
    ) -> Self {
        Self::with_executor(session_id, name, db.audit(), Box::new(move |request, policy, control| {
            if request.direction != Direction::Download { return Err("此队列仅支持下载".into()); }
            control.check()?;
            let path = ops_core::upload_path(&request.directory, &request.name)?;
            let (mut reader, size) = open(&path).map_err(|_| "无法读取远程文件")?;
            files::save(&db, request, policy, control, &mut reader, size)
        }))
    }

    fn state(&self) -> MutexGuard<'_, State> { self.0.state.lock().unwrap() }

    pub fn same_session(&self, other: &Self) -> bool { Arc::ptr_eq(&self.0, &other.0) }

    pub fn contains(&self, id: &str) -> bool { self.state().jobs.iter().any(|j| j.id == id) }

    pub fn rows(&self) -> Vec<Row> {
        let state = self.state();
        state.jobs.iter().map(|j| j.row(&self.0, !state.closed)).collect()
    }

    pub fn active(&self) -> bool { self.state().worker }

    pub fn enqueue(&self, requests: Vec<Request>) -> Result<usize> {
        let mut state = self.state();
        if state.closed { return Err("连接已断开".into()); }
        let count = requests.len();
        if !(1..=1000).contains(&count) { return Err("每批请选择 1 至 1,000 个文件".into()); }
        // Reject the entire batch before allocating IDs, starting I/O or recording events.
        for request in &requests { request.validate_for_queue()?; }
        let batch = Uuid::new_v4();
        state.jobs.extend(requests.into_iter().map(|r| Job::new(batch, r)));
        self.start(&mut state);
        Ok(count)
    }

    pub fn cancel(&self, id: &str) -> Result<()> {
        let mut state = self.state();
        let job = state.jobs.iter_mut().find(|j| j.id == id).ok_or("没有此传输任务")?;
        if !job.cancel("用户取消") { return Err("文件已提交或任务已结束".into()); }
        if job.phase == Phase::Cancelled {
            let event = job.event();
            state.events.push_back(event);
        }
        self.start(&mut state);
        Ok(())
    }

    pub fn disconnect(&self) {
        let mut state = self.state();
        if state.closed { return; }
        state.closed = true;
        let State { jobs, events, .. } = &mut *state;
        for job in jobs {
            if job.cancel("连接已断开") && job.phase == Phase::Cancelled {
                events.push_back(job.event());
            }
        }
        if !events.is_empty() { self.start(&mut state); }
    }

    pub fn resolve(&self, id: &str, policy: Policy, all: bool) -> Result<()> {
        let mut state = self.state();
        let job = state.jobs.iter_mut().find(|j| j.id == id && j.phase == Phase::Waiting && j.conflict)
            .ok_or("冲突已处理或任务已结束")?;
        let batch = job.batch;
        if policy == Policy::Skip {
            if !job.cancel("已跳过同名文件") { return Err("冲突已处理或任务已结束".into()); }
            let event = job.event();
            state.events.push_back(event);
        } else {
            // Resolving a conflict reopens the source. Until that succeeds,
            // neither the old inspection nor an earlier estimate is current.
            job.control.lock().size = None;
            job.conflict = false;
            job.policy = Some(policy);
        }
        if all {
            for j in &mut state.jobs {
                if j.batch == batch && j.phase == Phase::Waiting { j.policy = Some(policy); }
            }
        }
        self.start(&mut state);
        Ok(())
    }

    pub fn retry(&self, id: &str) -> Result<()> {
        let mut state = self.state();
        if state.closed { return Err("原连接已断开，请重新选择文件".into()); }
        let index = state.jobs.iter().position(|j| j.id == id && j.phase == Phase::Failed)
            .ok_or("只能重试失败的任务")?;
        let mut request = state.jobs.remove(index).request;
        // The original listing or local metadata predates the failed attempt.
        // Start at the tail with neither a stale size nor overwrite consent.
        request.estimate = None;
        state.jobs.push(Job::new(Uuid::new_v4(), request));
        self.start(&mut state);
        Ok(())
    }

    // A disconnected queue is retained until its history has been cleared.
    pub fn clear(&self, finished: bool) -> bool {
        let mut state = self.state();
        state.jobs.retain(|j| j.phase != Phase::Completed &&
            !(finished && matches!(j.phase, Phase::Cancelled | Phase::Failed)));
        state.closed && state.jobs.is_empty() && !state.worker
    }

    fn start(&self, state: &mut State) {
        if state.worker { return; }
        state.worker = true;
        let queue = self.clone();
        std::thread::spawn(move || queue.drain());
    }

    fn drain(&self) {
        loop {
            let mut state = self.state();
            if let Some(event) = state.events.pop_front() {
                drop(state);
                event.record(&self.0);
                continue;
            }
            // A conflict pauses only this FIFO and releases the SSH connection.
            let Some(job) = state.jobs.iter_mut().find(|j| j.phase == Phase::Waiting)
                .filter(|j| !j.conflict) else {
                state.worker = false;
                return;
            };
            job.phase = Phase::Running;
            let (id, request, policy, control) =
                (job.id.clone(), job.request.clone(), job.policy, job.control.clone());
            drop(state);
            let result = (self.0.execute)(&request, policy, &control);
            let mut state = self.state();
            let job = state.jobs.iter_mut().find(|j| j.id == id).expect("running job retained");
            job.finish(result);
            if !job.conflict {
                let event = job.event();
                state.events.push_back(event);
            }
        }
    }
}

#[test]
fn commit_boundary_keeps_wide_totals_and_reports_a_late_publish_failure() {
    // Freeze two max-sized jobs at the publish boundary without allocating file data.
    let dir = tempfile::tempdir().unwrap();
    let queue = Queue::with_executor("test".into(), "fixture".into(),
        Store(dir.path().into()).audit(), Box::new(|_, _, _| unreachable!()));
    let request = Request::download(".", "large".into(), dir.path().join("large"), Some(u64::MAX)).unwrap();
    let batch = Uuid::new_v4();
    let mut first = Job::new(batch, request.clone());
    first.phase = Phase::Running;
    first.control.lock().started = Some(Instant::now());
    first.control.lock().bytes = u64::MAX;
    first.control.commit().unwrap();
    queue.state().jobs.extend([first, Job::new(batch, request)]);

    let view = snapshot(std::slice::from_ref(&queue));
    let row = &view.rows[0];
    assert_eq!((row.progress.percent, row.progress.speed), (Some(99), 0));
    assert_eq!((view.progress.bytes, view.progress.total), (u64::MAX, Some(u64::MAX)));
    assert_eq!(view.progress.percent, Some(50));
    assert!(!row.cancellable && !row.retryable);
    assert!(queue.cancel(&row.id).is_err());
    queue.state().jobs[0].finish(Err("模拟提交失败".into()));
    let failed = &queue.rows()[0];
    assert_eq!(failed.phase, Phase::Failed);
    assert!(!failed.cancellable && failed.retryable);
    assert_eq!(failed.progress.percent, Some(99));
    assert_eq!(snapshot(&[queue]).progress.bytes, 0);
}

#[test]
fn windows_device_names_and_streams_are_checked_without_opening_them() {
    for name in ["cOn.txt", "PRN", "Aux .tar.gz", "NUL", "conin$", "ConOut$.log",
                 "COM1", "lpt9.txt", "COM¹.bin", "LPT²", "com³.log", "x:stream",
                 "file.", "file ", "x?", "a*b", "<x>", "a|b", "a\"b"] {
        assert!(invalid_windows_basename(name), "{name}");
    }
    for name in ["CONSOLE", "extra.NUL", ".aux", "COM10", "LPT1x", "图  片..🦀.txt"] {
        assert!(!invalid_windows_basename(name), "{name}");
    }
}

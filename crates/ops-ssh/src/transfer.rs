//! One FIFO per terminal session. A blocked SSH call never holds the queue lock.
//! A closed session can still display outcomes, but cannot keep a transport alive.
mod files;
mod replace;
#[cfg(test)]
mod tests;

use crate::{audit::{Action, AuditLog, Target}, Remote, Result, Store};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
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

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Policy { Skip, Overwrite, Rename }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Download {
    pub name: String,
    pub size: Option<u64>,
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

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub bytes: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
    pub speed: u64,
}

impl Progress {
    fn new(bytes: u64, total: Option<u64>, speed: u64, complete: bool) -> Self {
        let percent = if complete { Some(100) } else {
            total.map(|n| if n == 0 { 0 } else { (100 * bytes as u128 / n as u128).min(99) as u8 })
        };
        Self { bytes, total, percent, speed }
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

pub fn snapshot(queues: &[Queue]) -> Snapshot {
    let rows: Vec<_> = queues.iter().flat_map(Queue::rows).collect();
    let (mut bytes, mut total, mut speed) = (0u64, Some(0u64), 0u64);
    let mut completed = false;
    let mut pending = false;
    for row in &rows {
        match row.phase {
            Phase::Failed | Phase::Cancelled => continue,
            Phase::Completed => completed = true,
            _ => pending = true,
        }
        let p = &row.progress;
        bytes = bytes.saturating_add(p.bytes);
        total = total.zip(p.total).map(|(a,b)| a.saturating_add(b));
        speed = speed.saturating_add(p.speed);
    }
    Snapshot { rows, progress: Progress::new(bytes, total, speed, completed && !pending) }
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

    fn row(&self, owner: &Inner, connected: bool) -> Row {
        let m = self.control.lock();
        let speed = if self.phase == Phase::Running {
            m.started.map_or(0, |since| (m.bytes as f64 / since.elapsed().as_secs_f64().max(0.1)) as u64)
        } else { 0 };
        let total = if m.inspected { m.size } else { m.size.or(self.request.estimate) };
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
            cancellable: matches!(self.phase, Phase::Running | Phase::Waiting) &&
                !m.committing && m.cancelled.is_none(),
            retryable: connected && self.phase == Phase::Failed,
            progress: Progress::new(m.bytes, total, speed, self.phase == Phase::Completed),
        }
    }

    fn cancel(&mut self, reason: &'static str) -> bool {
        let mut m = self.control.lock();
        if m.committing || m.cancelled.is_some() ||
            !matches!(self.phase, Phase::Waiting | Phase::Running) { return false; }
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
                self.phase = Phase::Failed;
                self.reason = reason;
            }
        }
    }

    fn event(&self) -> TransferEvent {
        TransferEvent {
            direction: self.request.direction, phase: self.phase,
            name: self.request.name.clone(),
            size: self.control.lock().size.or_else(|| match self.request.direction {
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
        let job = state.jobs.iter_mut().find(|j| j.id == id && j.conflict).ok_or("冲突已处理或任务已结束")?;
        let batch = job.batch;
        if policy == Policy::Skip {
            job.cancel("已跳过同名文件");
            let event = job.event();
            state.events.push_back(event);
        } else {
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
        let job = state.jobs.remove(index);
        // A fresh attempt goes to the tail and never inherits overwrite consent.
        state.jobs.push(Job::new(Uuid::new_v4(), job.request));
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

//! One worker and one dedicated SSH route per saved forward.
//! Only registration and snapshot checks run under the desktop store lock.
mod relay;
mod remote;
mod socks;

use crate::{ForwardKind, ForwardRule, Profile, Remote, Result, Secret, Store};
use crate::audit::{Action, AuditLog, Target};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{self, ErrorKind},
    net::{Shutdown, SocketAddr, TcpStream},
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex},
    thread::{self, JoinHandle},
};

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "phase", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ForwardState {
    Stopped {
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    Starting,
    Running {
        listen_addr: SocketAddr,
        active_connections: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        last_error: Option<&'static str>,
    },
    Error { message: String },
}

#[derive(Serialize)]
pub struct ForwardStatus {
    pub rule: ForwardRule,
    #[serde(flatten)]
    pub state: ForwardState,
}

#[derive(Default)]
pub(super) struct Cancel {
    stopped: AtomicBool,
    audit: Option<(AuditLog, Target)>,
    // Interrupt a blocking handshake or authentication on any hop by
    // shutting down the outer transport. Never hold this lock around SSH.
    socket: Mutex<Option<TcpStream>>,
}

impl Cancel {
    fn record(&self, action: Action<'_>, success: bool) {
        if let Some((log, target)) = &self.audit { log.record(target, action, success); }
    }

    pub(super) fn stopped(&self) -> bool { self.stopped.load(Ordering::Acquire) }

    pub(super) fn watch(&self, socket: &TcpStream) -> Result<()> {
        let mut slot = self.socket.lock().unwrap();
        if self.stopped() { return Err("已取消转发".into()); }
        *slot = Some(socket.try_clone().map_err(|_| "无法管理转发连接")?);
        Ok(())
    }

    // Called only after authentication, when the route is nonblocking.
    // Peek without consuming any SSH bytes, even with no open channels.
    fn transport_closed(&self) -> bool {
        let slot = self.socket.lock().unwrap();
        let Some(socket) = slot.as_ref() else { return false; };
        match socket.peek(&mut [0]) {
            Ok(n) => n == 0,
            Err(e) => !matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted),
        }
    }

    fn shutdown(&self) {
        if let Some(socket) = self.socket.lock().unwrap().take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }
}

struct Job {
    rule: ForwardRule,
    profile_ids: Vec<String>,
    state: Arc<Mutex<ForwardState>>,
    cancel: Arc<Cancel>,
    worker: Option<JoinHandle<()>>,
}

impl Job {
    fn state(&self) -> ForwardState {
        let finished = self.worker.as_ref().is_some_and(|w| w.is_finished());
        let state = self.state.lock().unwrap().clone();
        if finished &&
            matches!(state, ForwardState::Running { .. } | ForwardState::Starting) {
            return ForwardState::Error { message: "转发线程意外退出".into() };
        }
        state
    }

    fn active(&self) -> bool {
        matches!(self.state(), ForwardState::Starting | ForwardState::Running { .. })
    }

    fn signal(&self) {
        self.cancel.stopped.store(true, Ordering::Release);
        // A running -R worker is nonblocking. Let it cancel the listener on
        // the live session first. Still interrupt blocking login on any hop.
        if self.rule.kind != ForwardKind::Remote ||
            !matches!(*self.state.lock().unwrap(), ForwardState::Running { .. }) {
            self.cancel.shutdown();
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) { self.signal(); }
}

#[derive(Default)]
pub struct Forwards {
    jobs: HashMap<String, Job>,
}

impl Forwards {
    // Retain startup errors until retry/edit. Include runtime snapshots so a
    // listener can still be stopped if the file becomes unreadable.
    pub fn statuses(&mut self) -> Vec<ForwardStatus> {
        let mut statuses = Vec::new();
        self.jobs.retain(|_, job| {
            let state = job.state();
            if matches!(state, ForwardState::Stopped { message: None }) { return false; }
            statuses.push(ForwardStatus { rule: job.rule.clone(), state });
            true
        });
        statuses
    }

    pub fn ensure_idle(&self, profile_id: &str) -> Result<()> {
        let names: Vec<_> = self.jobs.values()
            .filter(|j| j.profile_ids.iter().any(|id| id == profile_id) && j.active())
            .map(|j| format!("「{}」", j.rule.name)).collect();
        if !names.is_empty() {
            return Err(format!("请先停止使用此连接的端口转发：{}", names.join("、")));
        }
        Ok(())
    }

    fn editable(&self, id: &str) -> Result<()> {
        if self.jobs.get(id).is_some_and(Job::active) {
            return Err("转发正在启动或运行，请先停止该规则".into());
        }
        Ok(())
    }

    pub fn save(&mut self, db: &Store, rule: ForwardRule) -> Result<ForwardRule> {
        self.editable(&rule.id)?;
        let saved = db.save_forward(rule)?;
        self.jobs.remove(&saved.id);
        Ok(saved)
    }

    pub fn delete(&mut self, db: &Store, id: &str) -> Result<()> {
        self.editable(id)?;
        db.delete_forward(id)?;
        self.jobs.remove(id);
        Ok(())
    }

    pub fn start(&mut self, db: &Store, rule: ForwardRule, profiles: Vec<Profile>,
                 secrets: HashMap<String, Secret>) -> Result<()> {
        let result = self.start_checked(db, &rule, profiles, secrets);
        if result.is_err() {
            db.audit().record(&Target::lookup(db, &rule.profile_id), Action::Start(&rule), false);
        }
        result
    }

    fn start_checked(&mut self, db: &Store, rule: &ForwardRule, profiles: Vec<Profile>,
                     secrets: HashMap<String, Secret>) -> Result<()> {
        self.editable(&rule.id)?;
        // Compare both snapshots before handing any login input to the worker.
        let saved = db.list_forwards()?.into_iter().find(|r| r.id == rule.id)
            .ok_or("转发规则不存在")?;
        let route = db.route(&saved.profile_id)?;
        if &saved != rule || !route.matches_profiles(&profiles) {
            return Err("转发规则或连接路径已变更，请刷新后重试".into());
        }
        route.require_pins()?;
        let ids = profiles.into_iter().map(|p| p.id).collect();
        let audit = Some((db.audit(), Target::from(route.target())));
        self.spawn(saved, ids, audit, move |cancel, state, rule| {
            let remote = Remote::connect_with_cancel(&route, &secrets, Some(cancel))?;
            drop(secrets);
            remote.session.set_blocking(false);
            if let Some(socket) = cancel.socket.lock().unwrap().as_ref() {
                socket.set_nonblocking(true).map_err(|_| "无法设置非阻塞 SSH 连接")?;
            }
            let result = match rule.kind {
                ForwardKind::Remote => remote::serve(rule, cancel, state, |addr| {
                    // Passing None would request a wildcard bind in libssh2.
                    remote.session.channel_forward_listen(
                        addr.port(), Some(&addr.ip().to_string()), Some(relay::MAX_NEGOTIATING as u32),
                    ).map_err(Into::into)
                }),
                ForwardKind::Local | ForwardKind::Dynamic => relay::serve(rule, cancel, state, |peer, host, port| {
                    remote.session.channel_direct_tcpip(
                        host, port, Some((&peer.ip().to_string(), peer.port())),
                    ).map_err(|e| match e.code() {
                        // LIBSSH2_ERROR_CHANNEL_FAILURE / CHANNEL_REQUEST_DENIED
                        ssh2::ErrorCode::Session(-22) => io::Error::from(ErrorKind::PermissionDenied),
                        ssh2::ErrorCode::Session(-21) if e.message().contains("administratively prohibited") =>
                            io::Error::from(ErrorKind::PermissionDenied),
                        ssh2::ErrorCode::Session(-21) => io::Error::from(ErrorKind::ConnectionRefused),
                        _ => e.into(),
                    })
                }),
            };
            // Channel drops run in nonblocking mode. Finish freeing any
            // unacknowledged channels with the transport already shut down.
            cancel.shutdown();
            remote.session.set_timeout(1000);
            remote.session.set_blocking(true);
            result
        })
    }

    fn spawn(&mut self, rule: ForwardRule, profile_ids: Vec<String>, audit: Option<(AuditLog, Target)>,
             run: impl FnOnce(&Cancel, &Mutex<ForwardState>, &ForwardRule) -> Result<()> + Send + 'static)
             -> Result<()> {
        let state = Arc::new(Mutex::new(ForwardState::Starting));
        let cancel = Arc::new(Cancel { audit, ..Cancel::default() });
        let mut job = Job {
            rule: rule.clone(), profile_ids, state: state.clone(), cancel: cancel.clone(), worker: None,
        };
        let worker = thread::Builder::new().name("ssh-forward".into()).spawn(move || {
            let result = run(&cancel, &state, &rule);
            cancel.shutdown();
            let started = matches!(*state.lock().unwrap(), ForwardState::Running { .. });
            if !started { cancel.record(Action::Start(&rule), false); }
            if started || cancel.stopped() {
                cancel.record(Action::Stop(Some(&rule)), cancel.stopped() || result.is_ok());
            }
            *state.lock().unwrap() = match result {
                Err(message) if !cancel.stopped() && !started && rule.kind == ForwardKind::Remote =>
                    ForwardState::Stopped { message: Some(message) },
                Err(message) if !cancel.stopped() => ForwardState::Error { message },
                _ => ForwardState::Stopped { message: None },
            };
        }).map_err(|_| "无法启动端口转发线程")?;
        job.worker = Some(worker);
        self.jobs.insert(job.rule.id.clone(), job);
        Ok(())
    }

    // Join outside all desktop locks. The job remains protected until the
    // worker has actually dropped the listener, clients and SSH route.
    pub fn stop(&mut self, id: &str) -> Result<JoinHandle<()>> {
        let job = self.jobs.get_mut(id).ok_or("转发未运行")?;
        job.signal();
        job.worker.take().ok_or_else(|| "正在停止端口转发".into())
    }

    pub fn running_rule(&self, id: &str) -> Option<ForwardRule> {
        self.jobs.get(id).map(|job| job.rule.clone())
    }

    pub fn shutdown(&self) {
        for job in self.jobs.values() { job.signal(); }
    }

    pub fn active(&self) -> bool {
        self.jobs.values().any(Job::active)
    }
}

#[cfg(test)]
mod tests;

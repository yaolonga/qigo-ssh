#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use ops_ssh::{
    audit::{Action, AuditLog, Snapshot, Target},
    transfer::{self, Download, Policy, Queue, Request},
    metrics::{History, Monitor, Reading, Thresholds, Trend},
    settings::AppSettings,
    ssh_config,
    data_root, Auth, ConnectedProfile, Container, Filesystem, FingerprintTarget, ForwardRule, ForwardStatus, Forwards, ImportSummary, Input, Keychain, Listing,
    JournalEntry, ListeningPort, NetworkInterface, NoKeychain, Process, Profile, Reachability, Remote, Result, Secret, Service, Snippet, SnippetDraft, Store,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{atomic::{AtomicBool, Ordering}, mpsc::{sync_channel, SyncSender}, Arc, Mutex, MutexGuard},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

struct Session {
    profile_id: String,
    target: Target,
    server_ids: Vec<String>,
    input: SyncSender<Input>,
    cancelled: Arc<AtomicBool>,
    commands: Arc<Mutex<Remote>>,
    transfers: Queue,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
        self.transfers.disconnect();
    }
}

struct AppState {
    audit: AuditLog,
    db: Mutex<Store>,
    ssh_config: Mutex<Option<ssh_config::Import>>,
    metrics: Mutex<HashMap<String, Monitor>>,
    live: Mutex<HashMap<String, Session>>,
    forwards: Mutex<Forwards>,
    queues: Mutex<Vec<Queue>>,
}

impl AppState {
    // A window close need not unmount the React tabs. Give the PTY and
    // forwarding workers time to record their own final status, without
    // waiting indefinitely for DNS or a blocking handshake on exit.
    fn shutdown(&self) {
        use std::time::{Duration, Instant};
        if let Ok(runtime) = self.forwards.lock() { runtime.shutdown(); }
        if let Ok(live) = self.live.lock() {
            for session in live.values() {
                session.transfers.disconnect();
                session.cancelled.store(true, Ordering::Relaxed);
            }
        }
        let since = Instant::now();
        while since.elapsed() < Duration::from_secs(1) {
            let live = self.live.lock().is_ok_and(|sessions| !sessions.is_empty());
            let transferring = self.queues.lock().is_ok_and(|queues| queues.iter().any(Queue::active));
            if !live && !transferring && !self.forwards.lock().is_ok_and(|runtime| runtime.active()) { break; }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    m.lock().map_err(|_| "本地状态异常，请重新启动客户端".into())
}

async fn worker<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "后台任务中断")?
}

#[tauri::command]
async fn read_audit(state: State<'_, AppState>) -> Result<Snapshot> {
    let log = state.audit.clone();
    worker(move || log.read().map_err(|_| "读取审计日志失败，请检查文件大小、权限或稍后重试".into())).await
}

#[tauri::command]
async fn clear_audit(state: State<'_, AppState>) -> Result<()> {
    let log = state.audit.clone();
    worker(move || log.clear().map_err(|_| "清空审计日志失败，请检查文件权限或稍后重试".into())).await
}

#[tauri::command]
fn list_servers(state: State<'_, AppState>) -> Result<Vec<Profile>> {
    lock(&state.db)?.desktop_profiles()
}

#[tauri::command]
fn set_favorite(state: State<'_, AppState>, id: String, favorite: bool) -> Result<()> {
    lock(&state.db)?.set_favorite(&id, favorite)
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<AppSettings> {
    lock(&state.db)?.settings()
}

#[tauri::command]
fn save_settings(state: State<'_, AppState>, settings: Value) -> Result<()> {
    let settings = AppSettings::from_input(settings)?;
    lock(&state.db)?.save_settings(settings)
}

#[tauri::command]
fn reset_settings(state: State<'_, AppState>) -> Result<AppSettings> {
    lock(&state.db)?.reset_settings()
}

#[tauri::command]
fn list_snippets(state: State<'_, AppState>) -> Result<Vec<Snippet>> {
    lock(&state.db)?.list_snippets()
}

#[tauri::command]
fn save_snippet(state: State<'_, AppState>, snippet: SnippetDraft) -> Result<Snippet> {
    lock(&state.db)?.save_snippet(snippet)
}

#[tauri::command]
fn delete_snippet(state: State<'_, AppState>, id: String) -> Result<()> {
    lock(&state.db)?.delete_snippet(&id)
}

#[tauri::command]
fn list_forwards(state: State<'_, AppState>) -> Result<Vec<ForwardRule>> {
    lock(&state.db)?.list_forwards()
}

#[tauri::command]
fn forward_statuses(state: State<'_, AppState>) -> Result<Vec<ForwardStatus>> {
    Ok(lock(&state.forwards)?.statuses())
}

// Always lock the store before the runtime. Registration is atomic with
// respect to edits/deletes, including edits to any hop on the saved path.
#[tauri::command]
fn save_forward(state: State<'_, AppState>, rule: ForwardRule) -> Result<ForwardRule> {
    let db = lock(&state.db)?;
    lock(&state.forwards)?.save(&db, rule)
}

#[tauri::command]
fn delete_forward(state: State<'_, AppState>, id: String) -> Result<()> {
    let db = lock(&state.db)?;
    lock(&state.forwards)?.delete(&db, &id)
}

fn protect(secrets: HashMap<String, String>) -> HashMap<String, Secret> {
    secrets.into_iter().map(|(id, value)| (id, Secret::new(value))).collect()
}

#[tauri::command]
fn start_forward(state: State<'_, AppState>, rule: ForwardRule, profiles: Vec<Profile>,
                 secrets: HashMap<String, String>) -> Result<()> {
    let secrets = protect(secrets);
    let db = lock(&state.db)?;
    lock(&state.forwards)?.start(&db, rule, profiles, secrets)
}

#[tauri::command]
async fn stop_forward(state: State<'_, AppState>, id: String) -> Result<()> {
    let (rule, handle) = {
        let mut runtime = lock(&state.forwards)?;
        (runtime.running_rule(&id), runtime.stop(&id))
    };
    let result = match handle {
        Ok(handle) => worker(move || handle.join().map_err(|_| "转发线程意外退出".into())).await,
        Err(e) => Err(e),
    };
    // Normal completion is recorded by the worker, including a lost transport.
    if result.is_err() {
        if let Ok(db) = state.db.lock() {
            let rule = rule.or_else(|| db.list_forwards().ok()?.into_iter().find(|r| r.id == id));
            let target = rule.as_ref().map(|r| Target::lookup(&db, &r.profile_id)).unwrap_or_default();
            state.audit.record(&target, Action::Stop(rule.as_ref()), false);
        }
    }
    result
}

#[tauri::command]
async fn audit_terminal_copy(state: State<'_, AppState>, profile_id: String, success: bool) -> Result<()> {
    let db = Store(lock(&state.db)?.0.clone());
    worker(move || {
        let target = db.get(&profile_id).ok().as_ref().map(Target::from).unwrap_or_default();
        db.audit().record(&target, Action::CopyTerminal, success);
        Ok(())
    }).await
}

#[tauri::command]
async fn export_terminal_text(app: AppHandle, profile_id: String, file_name: String, text: String) -> Result<bool> {
    worker(move || {
        let state = app.state::<AppState>();
        let db = Store(lock(&state.db)?.0.clone());
        let target = db.get(&profile_id).ok().as_ref().map(Target::from).unwrap_or_default();
        Store::check_terminal_filename(&file_name)?;
        let Some(file) = app.dialog().file().set_title("导出终端文本 · 请选择新文件名")
            .add_filter("纯文本", &["txt"]).set_file_name(file_name).blocking_save_file() else {
            return Ok(false);
        };
        let result = file.into_path().map_err(|_| String::from("无法使用此保存位置"))
            .and_then(|path| db.save_terminal_text(&path, &text));
        state.audit.record(&target, Action::ExportTerminal, result.is_ok());
        result.map(|_| true)
    }).await
}

#[tauri::command]
async fn export_servers(app: AppHandle, date: String) -> Result<Option<usize>> {
    if date.len() != 10 || !date.bytes().enumerate().all(|(i, b)| {
        if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() }
    }) {
        app.state::<AppState>().audit.record(&Target::default(), Action::Export(None), false);
        return Err("无效的备份日期".into());
    }
    worker(move || {
        let Some(file) = app.dialog().file().set_title("导出配置 · 请选择新文件名")
            .add_filter("JSON 配置", &["json"])
            .set_file_name(format!("harbor-ssh-{date}.json")).blocking_save_file() else {
            return Ok(None);
        };
        let state = app.state::<AppState>();
        let path = file.into_path().map_err(|_| {
            state.audit.record(&Target::default(), Action::Export(None), false);
            "无法使用此保存位置"
        })?;
        let db = lock(&state.db)?;
        db.export_backup(&path).map(Some)
    }).await
}

#[tauri::command]
async fn import_servers(app: AppHandle) -> Result<Option<ImportSummary>> {
    worker(move || {
        let Some(file) = app.dialog().file().set_title("导入配置 · 请仅选择来源可信的备份")
            .add_filter("JSON 配置", &["json"]).blocking_pick_file() else {
            return Ok(None);
        };
        let state = app.state::<AppState>();
        let path = file.into_path().map_err(|_| {
            state.audit.record(&Target::default(), Action::Import(None), false);
            "无法使用此备份文件"
        })?;
        let db = lock(&state.db)?;
        db.import_backup(&path).map(Some)
    }).await
}

#[tauri::command]
async fn choose_ssh_config(app: AppHandle) -> Result<Option<ssh_config::Preview>> {
    worker(move || {
        let Some(file) = app.dialog().file().set_title("选择可信的 OpenSSH 客户端配置（ssh_config）")
            .blocking_pick_file() else { return Ok(None); };
        let state = app.state::<AppState>();
        // Reading a user-selected file can block. Only the final commit needs
        // the store lock, where the complete snapshot is compared again.
        let db = Store(lock(&state.db)?.0.clone());
        let home = app.path().home_dir().ok();
        let path = file.into_path().map_err(|_| "无法使用此配置文件")?;
        let mut pending = ssh_config::Import::open(&db, &path, home.as_deref()).inspect_err(|_| {
            state.audit.record(&Target::default(), Action::ImportSshConfig { names: &[], skipped: 0 }, false);
        })?;
        let preview = pending.preview(None, false)?;
        *lock(&state.ssh_config)? = Some(pending);
        Ok(Some(preview))
    }).await
}

#[tauri::command]
async fn select_ssh_config(app: AppHandle, token: String, selected: Vec<usize>, rename: bool)
    -> Result<ssh_config::Preview>
{
    worker(move || {
        let state = app.state::<AppState>();
        let mut pending = lock(&state.ssh_config)?;
        pending.as_mut().filter(|p| p.matches(&token)).ok_or("预览已失效，请重新选择文件")?
            .preview(Some(&selected), rename)
    }).await
}

#[tauri::command]
async fn confirm_ssh_config(app: AppHandle, token: String) -> Result<ImportSummary> {
    worker(move || {
        let state = app.state::<AppState>();
        let db = lock(&state.db)?;
        let mut pending = lock(&state.ssh_config)?;
        let result = pending.as_mut().ok_or("请重新选择文件")?.confirm(&db, &token)?;
        *pending = None;
        Ok(result)
    }).await
}

#[tauri::command]
fn cancel_ssh_config(state: State<'_, AppState>, token: String) -> Result<()> {
    let mut pending = lock(&state.ssh_config)?;
    if pending.as_ref().is_some_and(|p| p.matches(&token)) { *pending = None; }
    Ok(())
}

#[tauri::command]
fn data_directory(state: State<'_, AppState>) -> Result<String> {
    Ok(lock(&state.db)?.0.to_string_lossy().into_owned())
}

fn ensure_idle(state: &AppState, id: &str) -> Result<()> {
    lock(&state.forwards)?.ensure_idle(id)?;
    if lock(&state.live)?.values().any(|s| s.server_ids.iter().any(|p| p == id)) {
        return Err("请先断开使用该主机的连接（含经它转发的会话）".into());
    }
    Ok(())
}

#[tauri::command]
fn save_server(state: State<'_, AppState>, profile: Profile) -> Result<Profile> {
    let db = lock(&state.db)?;
    ensure_idle(&state, &profile.id).inspect_err(|_| {
        state.audit.record(&Target::from(&profile), Action::Update, false);
    })?;
    db.save(profile)
}

#[tauri::command]
async fn delete_server(app: AppHandle, id: String) -> Result<()> {
    worker(move || {
        let state = app.state::<AppState>();
        let db = lock(&state.db)?;
        ensure_idle(&state, &id).inspect_err(|_| {
            state.audit.record(&Target::lookup(&db, &id), Action::Delete, false);
        })?;
        let mut monitors = lock(&state.metrics)?;
        db.delete(&id)?;
        monitors.remove(&id);
        Ok(())
    }).await
}

#[tauri::command]
fn reset_fingerprint(state: State<'_, AppState>, target: FingerprintTarget) -> Result<Vec<Profile>> {
    let db = lock(&state.db)?;
    ensure_idle(&state, &target.id).inspect_err(|_| {
        state.audit.record(&Target::lookup(&db, &target.id), Action::ResetFingerprint, false);
    })?;
    db.reset_fingerprint(&target)
}

#[tauri::command]
fn import_fingerprint(state: State<'_, AppState>, target: FingerprintTarget, fingerprint: String) -> Result<Vec<Profile>> {
    let db = lock(&state.db)?;
    ensure_idle(&state, &target.id).inspect_err(|_| {
        state.audit.record(&Target::lookup(&db, &target.id), Action::ImportFingerprint, false);
    })?;
    db.import_fingerprint(&target, &fingerprint)
}

#[tauri::command]
async fn check_reachability(app: AppHandle, id: String) -> Result<Reachability> {
    worker(move || {
        let state = app.state::<AppState>();
        let route = lock(&state.db)?.route(&id)?;
        // Release the store lock before DNS or TCP.
        route.check_reachability(None)
    }).await
}

#[tauri::command]
async fn inspect_host(state: State<'_, AppState>, id: String) -> Result<String> {
    let route = lock(&state.db)?.route(&id);
    let result = worker(move || Remote::inspect(&route?)).await;
    if result.is_err() { failed_login(&state, &id); }
    result
}

// The login dialog is never opened for an unpinned route. Verify that
// condition against saved data, without accepting a UI-supplied log entry.
#[tauri::command]
fn audit_pin_rejection(state: State<'_, AppState>, id: String, forward_id: Option<String>) -> Result<()> {
    let db = lock(&state.db)?;
    let route = db.route(&id)?;
    if route.require_pins().is_ok() { return Ok(()); }
    let target = Target::from(route.target());
    if let Some(rule_id) = forward_id {
        if let Some(rule) = db.list_forwards()?.iter().find(|r| r.id == rule_id && r.profile_id == id) {
            state.audit.record(&target, Action::Start(rule), false);
        }
    } else if route.profiles().len() > 1 {
        state.audit.record(&target, Action::Connect, false);
    }
    Ok(())
}

fn failed_login(state: &AppState, id: &str) {
    let target = state.db.lock().map(|db| Target::lookup(&db, id)).unwrap_or_default();
    state.audit.record(&target, Action::Connect, false);
}

#[tauri::command]
async fn connect(app: AppHandle, id: String, session_id: String, fingerprint: String,
                 profiles: Vec<Profile>, secrets: HashMap<String, String>, cols: u32, rows: u32) -> Result<ConnectedProfile> {
    let mut secrets = protect(secrets);
    let context = app.clone();
    let requested = id.clone();
    let result = worker(move || {
        uuid::Uuid::parse_str(&session_id).map_err(|_| "无效的会话 ID")?;
        let state = app.state::<AppState>();
        let original = lock(&state.db)?.route(&id)?;
        // Never redirect a password entered against a stale login dialog.
        if !original.matches_profiles(&profiles) { return Err("连接路径已变更，请刷新后重试".into()); }
        let pinned = original.confirmed(fingerprint)?;
        for p in pinned.profiles() {
            if p.auth == Auth::Password && !secrets.contains_key(&p.id) {
                if let Some(value) = NoKeychain.lookup(&p.id)? {
                    secrets.insert(p.id.clone(), value);
                }
            }
        }
        let interactive = Remote::connect(&pinned, &secrets)?;
        let commands = Remote::connect(&pinned, &secrets)?;
        drop(secrets);
        let shell = interactive.shell(cols.clamp(2, 1000),rows.clamp(1, 500))?;
        let (tx,rx) = sync_channel(256);
        let cancelled = Arc::new(AtomicBool::new(false));
        let target = Target::from(pinned.target());
        let connected;
        {
            let db = lock(&state.db)?;
            let mut live = lock(&state.live)?;
            if live.contains_key(&session_id) { return Err("会话已存在".into()); }
            let pin = pinned.target().fingerprint.as_deref().ok_or("缺少主机指纹")?;
            connected = db.record_terminal_open(&original, pin, now_ms())?;
            let commands = Arc::new(Mutex::new(commands));
            let transfers = Queue::new(session_id.clone(), pinned.target().name.clone(), Store(db.0.clone()), &commands);
            live.insert(session_id.clone(), Session {
                profile_id:id.clone(), target:target.clone(),
                server_ids:profiles.into_iter().map(|p| p.id).collect(), input:tx, cancelled:cancelled.clone(),
                commands, transfers,
            });
        }
        state.audit.record(&target, Action::Connect, true);
        let handle = app.clone();
        std::thread::spawn(move || {
            let event = format!("terminal-{session_id}");
            let result = shell.pump(rx, &cancelled, |bytes| {
                handle.emit_to("main", &event, json!({"data":bytes})).map_err(|_| "终端窗口已关闭".into())
            });
            let state = handle.state::<AppState>();
            if let Ok(mut live) = state.live.lock() {
                if live.get(&session_id).is_some_and(|s| Arc::ptr_eq(&s.cancelled, &cancelled)) {
                    live.remove(&session_id);
                }
            }
            state.audit.record(&target, Action::Disconnect, result.is_ok());
            let _ = handle.emit_to("main", &event, json!({"closed":true,"error":result.err()}));
            if let Ok(mut monitors) = state.metrics.lock() {
                if state.live.lock().is_ok_and(|live| !live.values().any(|s| s.profile_id == id)) {
                    monitors.remove(&id);
                }
            };
        });
        Ok(connected)
    }).await;
    if result.is_err() { failed_login(&context.state::<AppState>(), &requested); }
    result
}

fn send(state: &AppState, id: &str, input: Input) -> Result<()> {
    lock(&state.live)?.get(id).ok_or("终端连接已关闭")?.input.try_send(input)
        .map_err(|_| "输入队列已满或连接已断开".into())
}

#[tauri::command]
fn terminal_input(state: State<'_, AppState>, session_id: String, data: String,
                  snippet_name: Option<String>, broadcast_enter: Option<bool>) -> Result<()> {
    if let Some(enter) = broadcast_enter {
        if snippet_name.is_some() { return Err("广播不能附带片段名称".into()); }
        let input = ops_ssh::ops_core::terminal::broadcast_input(data, enter)?;
        return send(&state, &session_id, input);
    }
    let target = snippet_name.as_ref().and_then(|_| {
        state.live.lock().ok()?.get(&session_id).map(|s| s.target.clone())
    });
    let result = if data.len() > 65536 { Err("单次输入超过 64 KiB".into()) }
        else { send(&state, &session_id, Input::Text(data.into_bytes())) };
    if let Some(name) = snippet_name {
        state.audit.record(&target.unwrap_or_default(), Action::Fill(&name), result.is_ok());
    }
    result
}

// One batch receipt, including failures detected by the UI before enqueue.
// No input text, snippet name, session token or error is accepted here.
#[tauri::command]
async fn audit_broadcast(state: State<'_, AppState>, outcomes: Vec<(String, bool)>) -> Result<()> {
    let db = Store(lock(&state.db)?.0.clone());
    worker(move || { db.audit_broadcast(&outcomes); Ok(()) }).await
}

#[tauri::command]
fn terminal_resize(state: State<'_, AppState>, session_id: String, cols: u32, rows: u32) -> Result<()> {
    send(&state, &session_id, Input::Resize(cols.clamp(2,1000),rows.clamp(1,500)))
}

#[tauri::command]
fn disconnect(state: State<'_, AppState>, session_id: String) -> Result<()> {
    // Dropping the session cancels the pump. It records the actual close once,
    // whether requested here, initiated remotely, or caused by an I/O error.
    let result = lock(&state.live)?.remove(&session_id).ok_or("终端连接已关闭").map(drop);
    if result.is_err() { state.audit.record(&Target::default(), Action::Disconnect, false); }
    result.map_err(Into::into)
}

fn connection(state: &AppState, id: &str) -> Result<Arc<Mutex<Remote>>> {
    Ok(lock(&state.live)?.get(id).ok_or("连接已断开")?.commands.clone())
}

// SFTP can hold the shared connection for an entire file. Bound the wait
// without holding the sessions lock or queueing work after disconnection.
fn read_snapshot<T>(conn: &Mutex<Remote>, cancelled: &AtomicBool,
                    query: impl FnOnce(&mut Remote) -> Result<Vec<T>>) -> Result<Vec<T>> {
    use std::{sync::TryLockError, time::{Duration, Instant}};
    let start = Instant::now();
    loop {
        if cancelled.load(Ordering::Relaxed) { return Err("连接已断开".into()); }
        match conn.try_lock() {
            Ok(mut remote) => {
                if cancelled.load(Ordering::Relaxed) { return Err("连接已断开".into()); }
                return query(&mut remote);
            }
            Err(TryLockError::Poisoned(_)) => return Err("命令通道异常，请重新连接".into()),
            Err(TryLockError::WouldBlock) if start.elapsed() < Duration::from_secs(3) =>
                std::thread::sleep(Duration::from_millis(25)),
            Err(_) => return Err("等待命令通道超时，请在采样或文件传输完成后刷新".into()),
        }
    }
}

// Only the typed desktop commands below choose the query and audit action.
async fn list_snapshot<T: Send + 'static>(app: AppHandle, session_id: String, action: Action<'static>,
    query: impl FnOnce(&mut Remote) -> Result<Vec<T>> + Send + 'static) -> Result<Vec<T>> {
    worker(move || {
        let state = app.state::<AppState>();
        let session = lock(&state.live)?.get(&session_id)
            .map(|s| (s.commands.clone(), s.cancelled.clone(), s.target.clone()));
        let Some((conn, cancelled, target)) = session else {
            state.audit.record(&Target::default(), action, false);
            return Err("连接已断开".into());
        };
        let mut result = read_snapshot(&conn, &cancelled, query);
        if cancelled.load(Ordering::Relaxed) || !lock(&state.live)?.get(&session_id)
            .is_some_and(|s| Arc::ptr_eq(&conn, &s.commands)) {
            result = Err("连接已断开".into());
        }
        state.audit.record(&target, action, result.is_ok());
        result
    }).await
}

#[tauri::command]
async fn list_services(app: AppHandle, session_id: String) -> Result<Vec<Service>> {
    list_snapshot(app, session_id, Action::ListServices, Remote::list_services_for_panel).await
}

#[tauri::command]
async fn read_journal(app: AppHandle, session_id: String, unit: String, lines: u16) -> Result<Vec<JournalEntry>> {
    list_snapshot(app, session_id, Action::READ_JOURNAL, move |remote| remote.read_journal(&unit, lines)).await
}

#[tauri::command]
async fn audit_journal_copy(state: State<'_, AppState>, session_id: String, success: bool) -> Result<()> {
    let target = lock(&state.live)?.get(&session_id).map(|s| s.target.clone()).unwrap_or_default();
    let audit = state.audit.clone();
    worker(move || {
        audit.record(&target, Action::COPY_JOURNAL, success);
        Ok(())
    }).await
}

#[tauri::command]
async fn list_processes(app: AppHandle, session_id: String) -> Result<Vec<Process>> {
    list_snapshot(app, session_id, Action::ListProcesses, |remote| remote.list_processes()).await
}

#[tauri::command]
async fn list_containers(app: AppHandle, session_id: String) -> Result<Vec<Container>> {
    list_snapshot(app, session_id, Action::ListContainers, |remote| remote.list_containers()).await
}

// Local-only operations. No AppState, SSH session, terminal input or user command text.
#[cfg(not(windows))]
mod local_wsl {
    use super::{Result, Value};

    const UNSUPPORTED: &str = "当前平台不支持 WSL。请在 Windows 桌面客户端中使用本机 WSL 与 Docker。";

    pub fn distros() -> Result<Vec<Value>> { Err(UNSUPPORTED.into()) }
    pub fn containers(_: String) -> Result<Vec<Value>> { Err(UNSUPPORTED.into()) }
    pub fn logs(_: String, _: String) -> Result<Value> { Err(UNSUPPORTED.into()) }
    pub fn terminal(_: String) -> Result<()> { Err(UNSUPPORTED.into()) }
}

#[cfg(windows)]
mod local_wsl {
    use super::{json, Result, Value};
    use ops_ssh::ops_core::{limited_bytes, wsl};
    use std::{
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{Command, Output, Stdio},
        thread,
        time::{Duration, Instant},
    };

    const UNAVAILABLE: &str = "无法启动 WSL。请在 Windows 上安装并启用 WSL，再刷新发行版列表。";
    const DOCKER_ERROR: &str = "无法读取容器。请确认发行版内已安装 Docker CLI、已启动 Docker 守护进程，且当前用户可访问 /var/run/docker.sock。";
    const LIMIT: u64 = 512 * 1024;

    fn command() -> Result<Command> {
        // Never search the working directory for wsl.exe.
        let root = std::env::var_os("SystemRoot").ok_or(UNAVAILABLE)?;
        let system = if cfg!(target_pointer_width = "32") { "Sysnative" } else { "System32" };
        Ok(Command::new(PathBuf::from(root).join(system).join("wsl.exe")))
    }

    fn distro_command(name: &str) -> Result<Command> {
        if !wsl::valid_distro(name) {
            return Err("不支持此 WSL 发行版名称".into());
        }
        let mut cmd = command()?;
        cmd.args(["-d", name]);
        Ok(cmd)
    }

    fn docker(name: &str) -> Result<Command> {
        let mut cmd = distro_command(name)?;
        // --exec bypasses the distribution's shell. Pin the local socket even
        // when the CLI's current context points to another machine.
        cmd.args(["--exec", "docker", "--host=unix:///var/run/docker.sock"]);
        Ok(cmd)
    }

    fn capture(cmd: &mut Command) -> Result<Output> {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const ERROR: &str = "读取 WSL 输出失败或超过 512 KiB 限制";
        let mut child = cmd.creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .spawn().map_err(|_| UNAVAILABLE)?;
        let stdout = child.stdout.take().ok_or(ERROR)?;
        let stderr = child.stderr.take().ok_or(ERROR)?;
        // Drain both pipes concurrently. A child waiting on a full pipe must
        // not prevent the deadline from being checked.
        let out = thread::spawn(move || limited_bytes(stdout, LIMIT));
        let err = thread::spawn(move || limited_bytes(stderr, LIMIT));
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) if out.is_finished() && err.is_finished() => {
                    let stdout = out.join().map_err(|_| ERROR)?.map_err(|_| ERROR)?;
                    let stderr = err.join().map_err(|_| ERROR)?.map_err(|_| ERROR)?;
                    if stdout.len() + stderr.len() > LIMIT as usize { return Err(ERROR.into()); }
                    return Ok(Output { status, stdout, stderr });
                }
                Ok(_) if start.elapsed() < Duration::from_secs(15) => thread::sleep(Duration::from_millis(25)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("WSL 响应超时或已中断，请稍后刷新".into());
                }
            }
        }
    }

    // Only the Windows management command uses UTF-16LE. Linux commands
    // return bytes directly, including non-ASCII UTF-8 log messages.
    fn decode_list(bytes: &[u8]) -> Result<String> {
        const ERROR: &str = "无法解码 WSL 发行版列表";
        if bytes.starts_with(&[0xff, 0xfe]) || bytes.contains(&0) {
            if bytes.len() % 2 != 0 { return Err(ERROR.into()); }
            let words: Vec<_> = bytes.chunks_exact(2).map(|p| u16::from_le_bytes([p[0], p[1]])).collect();
            let text = String::from_utf16(&words).map_err(|_| ERROR)?;
            return Ok(text.trim_end_matches('\0').into());
        }
        String::from_utf8(bytes.to_vec()).map_err(|_| ERROR.into())
    }

    pub fn distros() -> Result<Vec<Value>> {
        let output = capture(command()?.args(["--list", "--verbose"]))?;
        if !output.status.success() {
            return Err("无法列出发行版，请确认已启用 WSL 并安装了 Linux 发行版。".into());
        }
        let text = decode_list(&output.stdout)?;
        let start = text.trim_start_matches('\u{feff}').trim_start();
        if start.starts_with("Windows Subsystem for Linux has no installed distributions")
            || start.starts_with("适用于 Linux 的 Windows 子系统没有已安装的分发")
        {
            return Ok(Vec::new());
        }
        Ok(wsl::parse_distros(&text)?.into_iter().map(|d| json!({
            "name": d.name, "state": d.state, "version": d.version, "isDefault": d.is_default,
        })).collect())
    }

    pub fn containers(distro: String) -> Result<Vec<Value>> {
        let output = capture(docker(&distro)?.args(["ps", "--all", "--no-trunc", "--format", wsl::PS_FORMAT]))?;
        if !output.status.success() { return Err(DOCKER_ERROR.into()); }
        let text = std::str::from_utf8(&output.stdout).map_err(|_| "Docker 列表不是有效的 UTF-8")?;
        Ok(wsl::parse_containers(text)?.into_iter().map(|c| json!({
            "id": c.id, "name": c.name, "image": c.image, "state": c.state,
            "status": c.status, "ports": c.ports,
        })).collect())
    }

    pub fn logs(distro: String, container_id: String) -> Result<Value> {
        if !wsl::valid_container_id(&container_id) { return Err("无效的 Docker 容器 ID".into()); }
        let output = capture(docker(&distro)?.args(["logs", "--tail", "100", &container_id]))?;
        if !output.status.success() {
            return Err("无法读取日志，请检查 Docker、容器是否仍存在及日志驱动是否支持读取。".into());
        }
        // Docker forwards the container's two streams separately. Never
        // return raw command diagnostics on failure or send bytes to a PTY.
        Ok(json!({
            "stdout": String::from_utf8_lossy(&output.stdout),
            "stderr": String::from_utf8_lossy(&output.stderr),
        }))
    }

    pub fn terminal(distro: String) -> Result<()> {
        const CREATE_NEW_CONSOLE: u32 = 0x00000010;
        distro_command(&distro)?.creation_flags(CREATE_NEW_CONSOLE).spawn().map_err(|_| UNAVAILABLE)?;
        Ok(())
    }
}

#[tauri::command]
async fn list_wsl_distros() -> Result<Vec<Value>> {
    worker(local_wsl::distros).await
}

#[tauri::command]
async fn list_wsl_containers(distro: String) -> Result<Vec<Value>> {
    worker(move || local_wsl::containers(distro)).await
}

#[tauri::command]
async fn read_wsl_logs(distro: String, container_id: String) -> Result<Value> {
    worker(move || local_wsl::logs(distro, container_id)).await
}

#[tauri::command]
async fn open_wsl_terminal(distro: String) -> Result<()> {
    worker(move || local_wsl::terminal(distro)).await
}

#[tauri::command]
async fn list_ports(app: AppHandle, session_id: String) -> Result<Vec<ListeningPort>> {
    list_snapshot(app, session_id, Action::ListPorts, |remote| remote.list_ports()).await
}

#[tauri::command]
async fn list_filesystems(app: AppHandle, session_id: String) -> Result<Vec<Filesystem>> {
    list_snapshot(app, session_id, Action::ListFilesystems, |remote| remote.list_filesystems()).await
}

#[tauri::command]
async fn list_interfaces(app: AppHandle, session_id: String) -> Result<Vec<NetworkInterface>> {
    list_snapshot(app, session_id, Action::ListInterfaces, |remote| remote.list_interfaces()).await
}

fn now_ms() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

#[tauri::command]
async fn get_status(app: AppHandle, session_id: String) -> Result<Reading> {
    worker(move || {
        let state = app.state::<AppState>();
        let conn = connection(&state, &session_id)?;
        let snapshot = lock(&conn)?.sample_status()?;
        let timestamp = now_ms();
        let db = Store(lock(&state.db)?.0.clone());
        // Only commit samples from the same still-live session. Deletion also
        // takes the metrics lock, so a delayed SSH response can't revive history.
        let mut monitors = lock(&state.metrics)?;
        let (id, target) = {
            let live = lock(&state.live)?;
            let s = live.get(&session_id).filter(|s| Arc::ptr_eq(&conn, &s.commands))
                .ok_or("连接已断开")?;
            (s.profile_id.clone(), s.target.clone())
        };
        Ok(monitors.entry(id.clone()).or_default().record(&db, &id, &target, timestamp, snapshot))
    }).await
}

#[tauri::command]
async fn metric_history(app: AppHandle, id: String, hours: u16) -> Result<Trend> {
    worker(move || {
        let state = app.state::<AppState>();
        let db = Store(lock(&state.db)?.0.clone());
        db.get(&id)?;
        let mut monitors = lock(&state.metrics)?;
        match monitors.get_mut(&id) {
            Some(monitor) => monitor.history.query(&db, &id, hours, now_ms()),
            None => History::default().query(&db, &id, hours, now_ms()),
        }
    }).await
}

#[tauri::command]
async fn clear_metric_history(app: AppHandle, id: String) -> Result<()> {
    worker(move || {
        let state = app.state::<AppState>();
        let db = Store(lock(&state.db)?.0.clone());
        let mut monitors = lock(&state.metrics)?;
        db.clear_history(&id)?;
        if let Some(monitor) = monitors.get_mut(&id) { monitor.history = History::default(); }
        Ok(())
    }).await
}

#[tauri::command]
fn metric_thresholds(state: State<'_, AppState>) -> Result<Thresholds> {
    lock(&state.db)?.thresholds()
}

#[tauri::command]
async fn save_metric_thresholds(app: AppHandle, thresholds: Thresholds) -> Result<()> {
    worker(move || {
        let state = app.state::<AppState>();
        let db = Store(lock(&state.db)?.0.clone());
        let mut monitors = lock(&state.metrics)?;
        db.save_thresholds(thresholds)?;
        for monitor in monitors.values_mut() { monitor.alerts.disable_unchecked(thresholds); }
        Ok(())
    }).await
}

#[tauri::command]
fn reset_metric_thresholds(state: State<'_, AppState>) -> Result<()> {
    lock(&state.db)?.reset_thresholds()
}

#[tauri::command]
async fn exec_command(state: State<'_, AppState>, session_id: String, command: String) -> Result<Value> {
    let conn = connection(&state, &session_id)?;
    worker(move || lock(&conn)?.exec(&command)).await
}

#[tauri::command]
async fn list_files(state: State<'_, AppState>, session_id: String, path: String) -> Result<Listing> {
    let conn = connection(&state, &session_id)?;
    worker(move || lock(&conn)?.list_files(&path)).await
}

fn session_queue(state: &AppState, id: &str) -> Result<Queue> {
    Ok(lock(&state.live)?.get(id).ok_or("连接已断开")?.transfers.clone())
}

fn enqueue(state: &AppState, queue: Queue, requests: Vec<Request>) -> Result<usize> {
    let mut queues = lock(&state.queues)?;
    // A dialog may outlive its session. Only the original queue can accept this batch.
    let count = queue.enqueue(requests)?;
    if !queues.iter().any(|q| q.same_session(&queue)) { queues.push(queue); }
    Ok(count)
}

#[tauri::command]
async fn upload(app: AppHandle, session_id: String, path: String) -> Result<usize> {
    worker(move || {
        let state = app.state::<AppState>();
        let queue = session_queue(&state, &session_id)?;
        let Some(files) = app.dialog().file().set_title("选择要上传的文件（可多选）")
            .blocking_pick_files() else { return Ok(0) };
        if files.is_empty() { return Ok(0); }
        let requests = files.into_iter().map(|file| {
            Request::upload(&path, file.into_path().map_err(|_| "无法使用此文件位置")?)
        }).collect::<Result<Vec<_>>>()?;
        enqueue(&state, queue, requests)
    }).await
}

#[tauri::command]
async fn download(app: AppHandle, session_id: String, path: String, files: Vec<Download>) -> Result<usize> {
    worker(move || {
        let state = app.state::<AppState>();
        let queue = session_queue(&state, &session_id)?;
        if !(1..=1000).contains(&files.len()) { return Err("请选择 1 至 1,000 个文件".into()); }
        for file in &files { Request::check_download(&path, &file.name)?; }
        // No IPC argument can supply a local path. Only a validated single
        // component can be joined to the folder chosen in the native dialog.
        let batch = files.len() > 1;
        let picker = app.dialog().file();
        let selected = if batch {
            picker.set_title("选择批量下载目录").blocking_pick_folder()
        } else {
            picker.set_file_name(&files[0].name).blocking_save_file()
        };
        let Some(selected) = selected else { return Ok(0) };
        let local = selected.into_path().map_err(|_| "无法使用此保存位置")?;
        let requests = files.into_iter().map(|file| {
            let dest = if batch { local.join(&file.name) } else { local.clone() };
            Request::download(&path, file.name, dest, file.size)
        }).collect::<Result<Vec<_>>>()?;
        enqueue(&state, queue, requests)
    }).await
}

#[tauri::command]
fn transfer_status(state: State<'_, AppState>) -> Result<transfer::Snapshot> {
    let queues = lock(&state.queues)?.clone();
    Ok(transfer::snapshot(&queues))
}

fn transfer_queue(state: &AppState, id: &str) -> Result<Queue> {
    lock(&state.queues)?.iter().find(|q| q.contains(id)).cloned().ok_or_else(|| "传输任务已移除".into())
}

#[tauri::command]
fn cancel_transfer(state: State<'_, AppState>, id: String) -> Result<()> {
    transfer_queue(&state, &id)?.cancel(&id)
}

#[tauri::command]
fn retry_transfer(state: State<'_, AppState>, id: String) -> Result<()> {
    transfer_queue(&state, &id)?.retry(&id)
}

#[tauri::command]
fn resolve_transfer(state: State<'_, AppState>, id: String, policy: Policy, all: bool) -> Result<()> {
    transfer_queue(&state, &id)?.resolve(&id, policy, all)
}

#[tauri::command]
fn clear_transfers(state: State<'_, AppState>, finished: bool) -> Result<()> {
    lock(&state.queues)?.retain(|queue| !queue.clear(finished));
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let db = Store(data_root(&app.path().app_data_dir()?));
            app.manage(AppState {
                audit:db.audit(), db:Mutex::new(db), metrics:Mutex::new(HashMap::new()),
                live:Mutex::new(HashMap::new()), ssh_config:Mutex::new(None),
                forwards:Mutex::new(Forwards::default()), queues:Mutex::new(Vec::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_audit, clear_audit, audit_pin_rejection, audit_broadcast, audit_terminal_copy, export_terminal_text,
            get_settings, save_settings, reset_settings,
            list_servers, set_favorite, save_server, delete_server, export_servers, import_servers,
            choose_ssh_config, select_ssh_config, confirm_ssh_config, cancel_ssh_config,
            reset_fingerprint, import_fingerprint,
            metric_history, clear_metric_history, metric_thresholds, save_metric_thresholds, reset_metric_thresholds,
            list_snippets, save_snippet, delete_snippet,
            list_forwards, save_forward, delete_forward, start_forward, stop_forward, forward_statuses,
            data_directory, check_reachability, inspect_host, connect,
            terminal_input, terminal_resize, disconnect, exec_command, get_status,
            list_services, read_journal, audit_journal_copy,
            list_processes, list_containers, list_ports, list_filesystems, list_interfaces,
            list_wsl_distros, list_wsl_containers, read_wsl_logs, open_wsl_terminal,
            list_files, download, upload,
            transfer_status, cancel_transfer, retry_transfer, resolve_transfer, clear_transfers
        ])
        .build(tauri::generate_context!())
        .expect("Harbor SSH 启动失败")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) { app.state::<AppState>().shutdown(); }
        });
}

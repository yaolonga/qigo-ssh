//! Desktop and stdio share this journal. Only selected metadata crosses this
//! boundary. Never serialize a profile, IPC request, error or command result.
use crate::{ForwardKind, ForwardRule, ImportSummary, Profile, Store};
use ops_core::{allowed_command, valid_text};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions, TryLockError},
    io::{self, ErrorKind, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;

pub const LIMIT: u64 = 5 * 1024 * 1024;
const CURRENT: &str = "audit.jsonl";
const OLD: &str = "audit.jsonl.1";
const LOCK: &str = "audit.lock";

#[derive(Clone, Default)]
pub struct Target {
    id: Option<String>,
    name: Option<String>,
}

fn label(value: &str, max: usize) -> Option<String> {
    (valid_text(value, max) && !value.contains(['\u{2028}', '\u{2029}']) &&
        !value.contains("SHA256:") && !value.contains("PRIVATE KEY") &&
        !value.starts_with(['/', '\\']) && !value.contains(":\\"))
        .then(|| value.to_owned())
}

impl From<&Profile> for Target {
    fn from(p: &Profile) -> Self {
        Self { id: label(&p.id, 128), name: label(&p.name, 128) }
    }
}

impl Target {
    pub(crate) fn named(name: &str) -> Self {
        Self { id: None, name: label(name, 128) }
    }

    // Never copy arbitrary unrecognized request strings into the journal.
    pub fn lookup(db: &Store, id: &str) -> Self {
        match db.get(id) {
            Ok(p) => Self::from(&p),
            Err(_) => Self { id: uuid::Uuid::parse_str(id).ok().map(|v| v.to_string()), name: None },
        }
    }
}

pub enum Action<'a> {
    Create, Update, Delete,
    ResetFingerprint, ImportFingerprint,
    Import(Option<&'a ImportSummary>), Export(Option<usize>),
    ImportSshConfig { names: &'a [String], skipped: usize },
    Connect, Disconnect, CopyTerminal, ExportTerminal,
    Broadcast { succeeded: usize, failed: usize },
    ListServices, ListProcesses, ListContainers, ListPorts, ListFilesystems, ListInterfaces,
    Upload(&'a str, Option<u64>), Download(&'a str, Option<u64>),
    CancelUpload(&'a str, Option<u64>), CancelDownload(&'a str, Option<u64>),
    Start(&'a ForwardRule), Stop(Option<&'a ForwardRule>),
    Fill(&'a str),
    Metric(&'a crate::metrics::Change),
    Mcp { tool: &'a str, command: Option<&'a str>, duration: Duration },
    Clear,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    pub timestamp: u64,
    pub source: String,
    pub process_id: u32,
    pub category: String,
    pub action: String,
    pub server_id: Option<String>,
    pub server_name: Option<String>,
    pub success: bool,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

fn forward_summary(verb: &str, rule: &ForwardRule) -> String {
    let (kind, port) = match rule.kind {
        ForwardKind::Local => ("本地转发", Some(rule.local_port)),
        ForwardKind::Dynamic => ("动态转发", Some(rule.local_port)),
        ForwardKind::Remote => ("远程转发", rule.remote_port),
    };
    let name = label(&rule.name, 128).unwrap_or_default();
    let suffix = port.map(|p| format!(" · 端口 {p}")).unwrap_or_default();
    format!("{verb}{kind}「{name}」{suffix}")
}

impl Event {
    fn new(target: &Target, action: Action<'_>, success: bool) -> Self {
        use Action::*;
        let mut event = Self {
            timestamp: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64,
            source: "desktop".into(), process_id: std::process::id(),
            category: String::new(), action: String::new(),
            server_id: target.id.clone(), server_name: target.name.clone(), success,
            summary: String::new(), file_name: None, size_bytes: None, snippet_name: None,
            tool: None, command: None, duration_ms: None,
        };
        let (category, action, summary) = match action {
            Create => ("connection", "create", "新增连接".into()),
            Update => ("connection", "update", "修改连接".into()),
            Delete => ("connection", "delete", "删除连接".into()),
            ResetFingerprint => ("connection", "resetFingerprint", "重置主机指纹".into()),
            ImportFingerprint => ("connection", "importFingerprint", "导入主机指纹".into()),
            Import(counts) => ("config", "import", counts.map_or_else(|| "导入配置".into(),
                |s| format!("导入 {} 条连接，跳过 {} 条", s.imported, s.skipped))),
            ImportSshConfig { names, skipped } => {
                let mut summary = format!("OpenSSH 导入 {} 条连接，跳过 {skipped} 条", names.len());
                for name in names.iter().filter_map(|n| label(n, 128)) {
                    summary.push_str(&format!("「{name}」"));
                }
                ("config", "importSshConfig", summary)
            }
            Export(count) => ("config", "export", count.map_or_else(|| "导出配置".into(),
                |n| format!("导出 {n} 条连接"))),
            Connect => ("terminal", "connect", "建立终端连接".into()),
            Disconnect => ("terminal", "disconnect", "断开终端连接".into()),
            CopyTerminal => ("terminal", "copyTerminal", "复制终端文本".into()),
            ExportTerminal => ("terminal", "exportTerminal", "导出终端文本".into()),
            Broadcast { succeeded, failed } => ("terminal", "broadcast",
                format!("终端命令广播 · 成功 {succeeded} · 失败 {failed}")),
            ListServices => ("services", "listServices", "读取 systemd 服务状态".into()),
            ListProcesses => ("processes", "listProcesses", "读取进程状态".into()),
            ListContainers => ("containers", "listContainers", "读取 Docker 容器状态".into()),
            ListPorts => ("ports", "listPorts", "读取监听端口".into()),
            ListFilesystems => ("filesystems", "listFilesystems", "读取文件系统容量".into()),
            ListInterfaces => ("interfaces", "listInterfaces", "读取网络接口".into()),
            Upload(name, size) | Download(name, size) |
            CancelUpload(name, size) | CancelDownload(name, size) => {
                event.file_name = name.rsplit(['/', '\\']).next().and_then(|s| label(s, 1024));
                event.size_bytes = size;
                if matches!(action, CancelUpload(..)) { ("sftp", "cancelUpload", "取消上传".into()) }
                else if matches!(action, CancelDownload(..)) { ("sftp", "cancelDownload", "取消下载".into()) }
                else if matches!(action, Upload(..)) { ("sftp", "upload", "上传文件".into()) }
                else { ("sftp", "download", "下载文件".into()) }
            }
            Start(rule) => ("forward", "start", forward_summary("启动", rule)),
            Stop(Some(rule)) => ("forward", "stop", forward_summary("停止", rule)),
            Stop(None) => ("forward", "stop", "停止端口转发".into()),
            Fill(name) => {
                event.snippet_name = label(name, 128);
                ("snippet", "fill", "填入命令片段".into())
            }
            Metric(change) => {
                event.server_id = None;
                let (action, label) = if change.high { ("high", "超限") } else { ("recovered", "已恢复") };
                ("metrics", action, format!("{}{} · 当前 {:.2}% · 阈值 {}%",
                    change.metric.label(), label, change.value, change.threshold))
            }
            Mcp { tool, command, duration } => {
                event.source = "mcp".into();
                event.tool = Some(match tool {
                    "list_servers" | "exec_command" | "list_files" | "get_status" => tool,
                    _ => "unknown",
                }.into());
                if tool == "exec_command" {
                    event.command = command.and_then(|s| allowed_command(s).ok()).map(str::to_owned);
                }
                event.duration_ms = Some(duration.as_millis() as u64);
                ("mcp", "call", "调用只读工具".into())
            }
            Clear => ("audit", "clear", "日志已清空".into()),
        };
        event.category = category.into();
        event.action = action.into();
        event.summary = summary;
        event
    }

    fn line(&self) -> io::Result<Vec<u8>> {
        let mut line = serde_json::to_vec(self)?;
        line.push(b'\n');
        Ok(line)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub path: String,
    pub size_bytes: u64,
    pub events: Vec<Event>,
}

#[derive(Clone)]
pub struct AuditLog(PathBuf);

impl Store {
    pub fn audit(&self) -> AuditLog { AuditLog(self.0.clone()) }

    // Include targets that disconnected between confirmation and their turn.
    // Only copy identities from the local store, never raw IPC strings.
    pub fn audit_broadcast(&self, outcomes: &[(String, bool)]) {
        if outcomes.is_empty() { return; }
        let saved: HashMap<_, _> = self.list().unwrap_or_default().iter()
            .map(|p| (p.id.clone(), Target::from(p))).collect();
        let targets: Vec<_> = outcomes.iter().filter_map(|(id, _)| saved.get(id)).collect();
        let join = |labels: Vec<&str>| (!labels.is_empty()).then(|| labels.join("、"));
        let target = Target {
            id: join(targets.iter().filter_map(|t| t.id.as_deref()).collect()),
            name: join(targets.iter().filter_map(|t| t.name.as_deref()).collect()),
        };
        let succeeded = outcomes.iter().filter(|(_, ok)| *ok).count();
        let failed = outcomes.len() - succeeded;
        self.audit().record(&target, Action::Broadcast { succeeded, failed }, failed == 0);
    }
}

fn regular_size(path: &Path) -> io::Result<Option<u64>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(Some(meta.len())),
        Ok(_) => Err(ErrorKind::InvalidInput.into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn open(path: &Path, append: bool) -> io::Result<File> {
    regular_size(path)?;
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.read(true).write(true).create(true).append(append).open(path)
}

fn load_generation(path: &Path) -> io::Result<(Vec<u8>, u64)> {
    let Some(size) = regular_size(path)? else { return Ok((Vec::new(), 0)); };
    let mut file = File::open(path)?;
    // An externally enlarged generation must not hide the other one. Read
    // one extra byte so a row starting exactly at the boundary survives.
    if size > LIMIT { file.seek(SeekFrom::Start(size - LIMIT - 1))?; }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes)?;
    if size > LIMIT {
        let start = bytes.iter().position(|b| *b == b'\n').map_or(bytes.len(), |i| i + 1);
        bytes.drain(..start);
    }
    Ok((bytes, size))
}

impl AuditLog {
    pub fn reserved(&self, path: &Path) -> bool {
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else { return false };
        if ![CURRENT, OLD, LOCK].iter().any(|v| name.eq_ignore_ascii_case(v)) { return false; }
        path.parent().is_some_and(|p| p == self.0 ||
            matches!((p.canonicalize(), self.0.canonicalize()), (Ok(a), Ok(b)) if a == b))
    }

    // The sidecar inode survives rotation and clearing. Closing the handle
    // releases the OS lock even if a writer dies. Bound contention on busy logs.
    fn lock(&self) -> io::Result<File> {
        fs::create_dir_all(&self.0)?;
        let file = open(&self.0.join(LOCK), false)?;
        let start = Instant::now();
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(file),
                Err(TryLockError::Error(e)) => return Err(e),
                Err(TryLockError::WouldBlock) if start.elapsed() < Duration::from_millis(500) =>
                    thread::sleep(Duration::from_millis(2)),
                Err(_) => return Err(ErrorKind::TimedOut.into()),
            }
        }
    }

    /// Recording must not change the outcome of the operation being observed.
    pub fn record(&self, target: &Target, action: Action<'_>, success: bool) {
        let _ = self.append(Event::new(target, action, success));
    }

    fn append(&self, event: Event) -> io::Result<()> {
        let mut line = event.line()?;
        let _guard = self.lock()?;
        let path = self.0.join(CURRENT);
        let mut file = open(&path, true)?;
        let len = file.metadata()?.len();
        // Isolate a partial last line left by a crash from the next good event.
        let mut last = [b'\n'];
        if len > 0 {
            file.seek(SeekFrom::End(-1))?;
            file.read_exact(&mut last)?;
        }
        let separate = last != [b'\n'];
        if len + line.len() as u64 + u64::from(separate) > LIMIT {
            drop(file);
            let old = self.0.join(OLD);
            regular_size(&old)?;
            fs::rename(&path, old)?;
            file = open(&path, true)?;
        } else if separate {
            line.insert(0, b'\n');
        }
        file.write_all(&line)
    }

    pub fn read(&self) -> io::Result<Snapshot> {
        let path = self.0.join(CURRENT);
        let ((current, size_bytes), (old, _)) = {
            let _guard = self.lock()?;
            (load_generation(&path)?, load_generation(&self.0.join(OLD))?)
        };
        // Decode outside the lock. Split bytes first so invalid UTF-8 is local
        // to one line. Reverse append order breaks ties within a millisecond.
        let mut events: Vec<Event> = [&current, &old].into_iter()
            .flat_map(|bytes| bytes.rsplit(|b| *b == b'\n'))
            .filter(|line| !line.is_empty())
            .filter_map(|line| serde_json::from_slice::<Event>(line).ok())
            .filter(|e| e.timestamp <= 8_640_000_000_000_000 && !e.summary.is_empty())
            .collect();
        events.sort_by_key(|e| std::cmp::Reverse(e.timestamp));
        Ok(Snapshot { path: path.to_string_lossy().into_owned(), size_bytes, events })
    }

    // Prepare a complete replacement before removing either generation.
    // Unlike passive recording, an explicit clear must report I/O failures.
    pub fn clear(&self) -> io::Result<()> {
        let _guard = self.lock()?;
        let path = self.0.join(CURRENT);
        let old = self.0.join(OLD);
        regular_size(&path)?;
        let mut temp = NamedTempFile::new_in(&self.0)?;
        temp.write_all(&Event::new(&Target::default(), Action::Clear, true).line()?)?;
        temp.as_file().sync_all()?;
        if regular_size(&old)?.is_some() { fs::remove_file(old)?; }
        temp.persist(path)?;
        Ok(())
    }
}

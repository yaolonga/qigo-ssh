//! Desktop and stdio share this journal. Only selected metadata crosses this
//! boundary. Never serialize a profile, IPC request, error or command result.
use crate::{contains_text_controls, ForwardKind, ForwardRule, ImportSummary, Profile, Store};
use ops_core::allowed_command;
use serde::{
    de::{self, IgnoredAny, MapAccess, Visitor},
    Deserialize, Deserializer, Serialize,
};
use std::{
    collections::{HashMap, HashSet},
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
const LOCK_TIMEOUT: Duration = Duration::from_millis(500);
const LOCK_RETRY: Duration = Duration::from_millis(2);
const MAX_TIMESTAMP_MS: u64 = 8_640_000_000_000_000;
const LABEL_BYTES: usize = 128;
const FILE_NAME_BYTES: usize = 1024;
const SUMMARY_BYTES: usize = 1024;
// Bound new batches before JSON escaping. Older batches remain readable.
const BATCH_BYTES: usize = 64 * 1024;

#[derive(Clone, Default)]
pub struct Target {
    id: Option<String>,
    name: Option<String>,
}

fn timestamp(now: SystemTime) -> u64 {
    let ms = now.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    ms.min(u128::from(MAX_TIMESTAMP_MS)) as u64
}

// Hangul fillers and blank Braille aren't Unicode whitespace. Like joiners
// and variation selectors, they need other content in a label or summary.
fn modifier_or_filler(c: char) -> bool {
    matches!(c, '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
        '\u{200c}' | '\u{200d}' | '\u{180b}'..='\u{180d}' | '\u{180f}' |
        '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}')
}

fn has_content(value: &str) -> bool {
    value.chars().any(|c| !c.is_whitespace() && !modifier_or_filler(c))
}

fn is_noncharacter(c: char) -> bool {
    // Unicode reserves this block and the final two code points of every plane.
    matches!(c, '\u{fdd0}'..='\u{fdef}') || (c as u32 & 0xffff) >= 0xfffe
}

fn safe_text(value: &str) -> bool {
    if contains_text_controls(value) || value.chars().any(|c| is_noncharacter(c) || matches!(c,
        '\u{00ad}' | '\u{034f}' | '\u{17b4}'..='\u{17b5}' | '\u{180e}' | '\u{200b}' |
        '\u{2060}'..='\u{2065}' | '\u{206a}'..='\u{206f}' |
        '\u{feff}' | '\u{fff0}'..='\u{fffb}' | '\u{13430}'..='\u{1343f}' |
        '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' |
        // Leave supplementary variation selectors available alongside visible text.
        '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}')) {
        return false;
    }
    !contains_sensitive_marker(value)
}

fn contains_sensitive_marker(value: &str) -> bool {
    // Only fold the matching copy. Display, byte budgets and allowlists use the original.
    let mut text = String::with_capacity(value.len());
    for c in value.chars() {
        if modifier_or_filler(c) { continue; }
        let c = match c {
            // Fold key characters only. Keep URI path and query boundaries intact.
            '０'..='９' | 'Ａ'..='Ｚ' | 'ａ'..='ｚ' => char::from((c as u32 - 0xfee0) as u8),
            '＿' => '_',
            '－' => '-',
            '＂' | '“' | '”' => '"',
            '＇' | '‘' | '’' => '\'',
            '：' => ':',
            '＝' => '=',
            c if c.is_whitespace() => {
                if text.ends_with(' ') { continue; }
                ' '
            }
            _ => c,
        };
        text.push(c.to_ascii_lowercase());
    }
    if text.contains("private key") || text.contains("private_key") || text.contains("bearer ") {
        return true;
    }
    // A port or an @ in the path is not a password in the URI's user information.
    if text.split("://").skip(1).any(|rest| {
        let authority = rest.split(['/', '?', '#', ' ']).next().unwrap_or_default();
        authority.rsplit_once('@').is_some_and(|(user_info, _)| user_info.contains(':'))
    }) {
        return true;
    }
    // Also recognize quoted keys in embedded JSON and spaces before the separator.
    text.match_indices([':', '=']).any(|(pos, _)| {
        let key = text[..pos].trim_end().trim_end_matches(['"', '\'']).trim_end();
        ["sha256", "password", "passphrase", "token", "api_key", "api-key", "api key",
            "apikey", "private-key", "privatekey", "authorization", "secret"]
            .iter().any(|name| key.ends_with(name))
    })
}

fn valid_label(value: &str, max: usize) -> bool {
    value.len() <= max && has_content(value) && safe_text(value) &&
        !value.starts_with(['/', '\\']) && !value.contains(":\\") && !value.contains(":/")
}

fn label(value: &str, max: usize) -> Option<String> {
    valid_label(value, max).then(|| value.to_owned())
}

impl From<&Profile> for Target {
    fn from(p: &Profile) -> Self {
        Self { id: label(&p.id, LABEL_BYTES), name: label(&p.name, LABEL_BYTES) }
    }
}

impl Target {
    pub(crate) fn named(name: &str) -> Self {
        Self { id: None, name: label(name, LABEL_BYTES) }
    }

    fn broadcast<'a>(targets: impl Iterator<Item = &'a Target>) -> Self {
        let mut batch = Self::default();
        for target in targets {
            for (field, value) in [(&mut batch.id, &target.id), (&mut batch.name, &target.name)] {
                let Some(value) = value else { continue };
                let list = field.get_or_insert_with(String::new);
                if !list.is_empty() { list.push('、'); }
                // Omit both lists together to avoid implying a partial set of targets.
                if list.len() + value.len() > BATCH_BYTES { return Self::default(); }
                list.push_str(value);
            }
        }
        batch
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
    let name = label(&rule.name, LABEL_BYTES).unwrap_or_default();
    let suffix = port.map(|p| format!(" · 端口 {p}")).unwrap_or_default();
    format!("{verb}{kind}「{name}」{suffix}")
}

impl Event {
    /// Match the desktop source filter without changing the source in exports.
    pub fn source_key(&self) -> &'static str {
        if self.source == "mcp" { "mcp" } else { "desktop" }
    }

    fn set_mcp_call(&mut self, tool: &str, command: Option<&str>) {
        self.tool = Some(match tool {
            "list_servers" | "exec_command" | "list_files" | "get_status" => tool,
            _ => "unknown",
        }.into());
        self.command = command.filter(|_| tool == "exec_command")
            .and_then(|s| allowed_command(s).ok()).map(str::to_owned);
    }

    fn new(target: &Target, action: Action<'_>, success: bool) -> Self {
        use Action::*;
        let mut event = Self {
            timestamp: timestamp(SystemTime::now()),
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
                let counts_len = summary.len();
                for name in names.iter().filter_map(|n| label(n, LABEL_BYTES)) {
                    if summary.len() + "「」".len() + name.len() > BATCH_BYTES {
                        summary.truncate(counts_len);
                        break;
                    }
                    summary.push('「');
                    summary.push_str(&name);
                    summary.push('」');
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
                event.file_name = name.rsplit(['/', '\\']).next().and_then(|s| label(s, FILE_NAME_BYTES));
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
                event.snippet_name = label(name, LABEL_BYTES);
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
                event.set_mcp_call(tool, command);
                event.duration_ms = Some(u64::try_from(duration.as_millis()).unwrap_or(u64::MAX));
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
        // An event too large for an empty generation must never trigger rotation.
        if line.len() as u64 > LIMIT { return Err(ErrorKind::InvalidData.into()); }
        Ok(line)
    }

    fn from_line(line: &[u8]) -> Option<Self> {
        // Serde also accepts positional structs. The journal requires JSON objects.
        if !line.trim_ascii_start().starts_with(b"{") { return None; }
        // Duplicate keys make the effective redaction and source policy depend on
        // parser order. Treat such hand-edited rows as damaged instead of allowing
        // one value to hide another value in the same object.
        if !unique_object_keys(line) { return None; }
        let mut event: Self = serde_json::from_slice(line).ok()?;
        // Never turn a corrupt key into a different, valid filter value.
        if event.timestamp > MAX_TIMESTAMP_MS ||
            event.source.len() > LABEL_BYTES || !safe_text(&event.source) ||
            !valid_label(&event.category, LABEL_BYTES) || !valid_label(&event.action, LABEL_BYTES) ||
            !has_content(&event.summary) || !safe_text(&event.summary) {
            return None;
        }

        // Older imports and broadcasts predate the batch limit. Keep their
        // lists intact. Only ordinary display text may be shortened in place.
        let kind = (event.category.as_str(), event.action.as_str());
        if kind != ("config", "importSshConfig") && event.summary.len() > SUMMARY_BYTES {
            let end = event.summary.floor_char_boundary(SUMMARY_BYTES - '…'.len_utf8());
            event.summary.truncate(end);
            event.summary.push('…');
        }
        let target_max = if kind == ("terminal", "broadcast") { LIMIT as usize } else { LABEL_BYTES };
        event.server_id = event.server_id.filter(|s| valid_label(s, target_max));
        event.server_name = event.server_name.filter(|s| valid_label(s, target_max));
        event.snippet_name = event.snippet_name.filter(|s| valid_label(s, LABEL_BYTES));
        event.file_name = event.file_name.filter(|s| valid_label(s, FILE_NAME_BYTES) && !s.contains(['/', '\\']));

        // A hand-edited journal can contain a raw request or diagnostic.
        // Apply the same allowlist to snapshots as to fresh writes.
        let tool = event.tool.take();
        let command = event.command.take();
        if event.source_key() == "mcp" {
            if let Some(tool) = tool { event.set_mcp_call(&tool, command.as_deref()); }
        } else {
            event.duration_ms = None;
        }
        Some(event)
    }
}

struct UniqueKeys;

impl<'de> Visitor<'de> for UniqueKeys {
    type Value = ();

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("an audit event object")
    }

    fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
    where
        A: MapAccess<'de>,
    {
        let mut keys = HashSet::new();
        while let Some(key) = map.next_key::<String>()? {
            if !keys.insert(key) {
                return Err(de::Error::custom("duplicate audit field"));
            }
            map.next_value::<IgnoredAny>()?;
        }
        Ok(())
    }
}

fn unique_object_keys(line: &[u8]) -> bool {
    let mut deserializer = serde_json::Deserializer::from_slice(line);
    deserializer.deserialize_map(UniqueKeys).is_ok()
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
        let target = Target::broadcast(outcomes.iter().filter_map(|(id, _)| saved.get(id)));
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
        while start.elapsed() < LOCK_TIMEOUT {
            match file.try_lock() {
                Ok(()) => return Ok(file),
                Err(TryLockError::Error(e)) => return Err(e),
                Err(TryLockError::WouldBlock) =>
                    thread::sleep(LOCK_RETRY.min(LOCK_TIMEOUT.saturating_sub(start.elapsed()))),
            }
        }
        Err(ErrorKind::TimedOut.into())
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
        if len.saturating_add(line.len() as u64 + u64::from(separate)) > LIMIT {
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
            .filter_map(Event::from_line)
            .collect();
        // Wall time may go backwards. Stable sorting retains the reverse order for ties.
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
        // tempfile can attach the data directory to errors. Expose only the kind.
        let mut temp = NamedTempFile::new_in(&self.0).map_err(|e| e.kind())?;
        temp.write_all(&Event::new(&Target::default(), Action::Clear, true).line()?)?;
        temp.as_file().sync_all()?;
        if regular_size(&old)?.is_some() { fs::remove_file(old)?; }
        temp.persist(path).map_err(|e| e.error.kind())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writer_timestamp_stays_in_the_readable_range() {
        let tick = Duration::from_millis(1);
        assert_eq!(timestamp(UNIX_EPOCH - tick), 0);
        assert_eq!(timestamp(UNIX_EPOCH + tick), 1);
        // Some platforms cannot represent the upper JavaScript Date limit.
        if let Some(beyond) = UNIX_EPOCH.checked_add(Duration::from_millis(MAX_TIMESTAMP_MS + 1)) {
            assert_eq!(timestamp(beyond - tick), MAX_TIMESTAMP_MS);
            assert_eq!(timestamp(beyond), MAX_TIMESTAMP_MS);
        }
    }

    #[test]
    fn final_size_guard_counts_json_escaping_and_newline() {
        // Exercise the last guard independently of the bounds on public actions.
        let mut event = Event::new(&Target::default(), Action::Connect, true);
        let remaining = LIMIT as usize - event.line().unwrap().len();
        event.summary.push_str(&"\"".repeat(remaining / 2));
        if remaining % 2 != 0 { event.summary.push('a'); }
        assert_eq!(event.line().unwrap().len() as u64, LIMIT);
        event.summary.push('b');
        assert_eq!(event.line().err().unwrap().kind(), ErrorKind::InvalidData);
    }
}

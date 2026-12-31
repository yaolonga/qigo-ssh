use crate::audit::{Action, Target};
use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
use ops_core::{check_access, valid_text, validate_profile, Result};
use serde::{Deserialize, Serialize};
use std::{fs, io::{ErrorKind, Read, Write}, path::{Path, PathBuf}};
use tempfile::NamedTempFile;

mod backup;
mod fingerprints;
pub mod metrics;
mod forwards;
mod route;
pub mod ssh_config;
pub mod settings;
mod snippets;
pub use backup::ImportSummary;
pub use fingerprints::FingerprintTarget;
pub use forwards::{ForwardKind, ForwardRule};
pub use route::{ConnectedProfile, Route};
pub use snippets::{Snippet, SnippetDraft};

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Auth { Password, Key }

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth: Auth,
    pub key_path: Option<String>,
    pub fingerprint: Option<String>,
    #[serde(default)]
    pub mcp: bool,
    #[serde(default)]
    pub jump_profile_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub favorite: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<u64>,
}

// The wire fingerprint is an OpenSSH SHA-256 digest without Base64 padding.
fn valid_pin(pin: &str) -> bool {
    pin.strip_prefix("SHA256:").is_some_and(|digest| {
        digest.len() == 43 && STANDARD_NO_PAD.decode(digest).is_ok_and(|bytes| bytes.len() == 32)
    })
}

// Match the reachability display rules without stripping characters from
// identities. Each field still decides whether empty or blank text is legal.
fn valid_profile_text(text: &str) -> bool {
    if crate::contains_text_controls(text) { return false; }
    let mut has_content = false;
    for c in text.chars() {
        match c {
            '\u{00ad}' | '\u{034f}' | '\u{17b4}'..='\u{17b5}' | '\u{180e}' | '\u{200b}' |
            '\u{2060}'..='\u{2065}' | '\u{206a}'..='\u{206f}' |
            '\u{feff}' | '\u{fff0}'..='\u{fffb}' |
            '\u{13430}'..='\u{1343f}' | '\u{1bca0}'..='\u{1bca3}' |
            '\u{1d173}'..='\u{1d17a}' |
            // Include reserved default-ignorables, except the selectors below.
            '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}' => return false,
            // JSON accepts Unicode noncharacters, including the last two scalars of each plane.
            '\u{fdd0}'..='\u{fdef}' => return false,
            _ if (c as u32 & 0xffff) >= 0xfffe => return false,
            // Fillers, blank Braille, joiners and selectors can accompany text.
            '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
            '\u{200c}' | '\u{200d}' | '\u{180b}'..='\u{180d}' | '\u{180f}' |
            '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}' => {}
            _ if !c.is_whitespace() => has_content = true,
            _ => {}
        }
    }
    has_content || text.trim().is_empty()
}

fn valid_profile_id(id: &str) -> bool {
    valid_text(id, 128) && valid_profile_text(id)
}

impl Profile {
    fn clear_usage(&mut self) {
        self.favorite = false;
        self.last_used_at = None;
    }

    pub fn validate(&self) -> Result<()> {
        if self.name.len() > 128 {
            return Err("连接名称不能超过 128 个 UTF-8 字节".into());
        }
        if self.username.len() > 128 {
            return Err("用户名不能超过 128 个 UTF-8 字节".into());
        }
        if !valid_profile_text(&self.name) || !valid_profile_text(&self.username) {
            return Err("连接名称和用户名不能包含控制字符、Unicode 非字符或仅由不可见字符组成".into());
        }
        if self.last_used_at.is_some_and(|ms| ms > 8_640_000_000_000_000) {
            return Err("最近使用时间超出有效范围".into());
        }
        if let Some(jump) = &self.jump_profile_id {
            if jump.is_empty() { return Err("跳板机连接不存在".into()); }
            if jump == &self.id { return Err("不能将连接自身设为跳板机".into()); }
        }
        match self.auth {
            Auth::Password if self.key_path.is_some() || self.mcp =>
                return Err("密码连接不能保存私钥路径或启用 MCP".into()),
            Auth::Key if self.key_path.is_none() => return Err("请选择私钥文件".into()),
            _ => {}
        }
        if let Some(path) = &self.key_path {
            if path.len() > 4096 {
                return Err("私钥路径不能超过 4096 个 UTF-8 字节".into());
            }
            if !valid_profile_text(path) {
                return Err("私钥路径不能包含控制字符、Unicode 非字符或不可见格式符".into());
            }
        }
        if self.tags.len() > 16 {
            return Err("每条连接最多 16 个标签".into());
        }
        // Check the original text before trimming, including at the edges.
        if std::iter::once(&self.group).chain(&self.tags).any(|s| !valid_profile_text(s)) {
            return Err("分组和标签不能包含控制字符、Unicode 非字符或仅由不可见字符组成".into());
        }
        if self.group.trim().len() > 64 {
            return Err("分组名称不能超过 64 个 UTF-8 字节".into());
        }
        if self.tags.iter().any(|t| t.trim().len() > 32 || t.contains([',', '，'])) {
            return Err("单个标签限 32 个 UTF-8 字节，不能包含逗号".into());
        }
        if self.username.is_empty() && !self.mcp {
            return ops_core::validate_profile_fields(&self.name, &self.host, self.port, None, self.key_path.as_deref());
        }
        validate_profile(&self.name, &self.host, self.port, &self.username, self.key_path.as_deref())
    }

    fn validate_and_normalize(&mut self) -> Result<()> {
        self.validate()?;
        self.group = self.group.trim().to_owned();
        // Exact, case-sensitive matches. Keep the first occurrence and its position.
        let mut tags = Vec::new();
        for value in &self.tags {
            let tag = value.trim();
            if !tag.is_empty() && !tags.iter().any(|t| t == tag) {
                tags.push(tag.to_owned());
            }
        }
        self.tags = tags;
        Ok(())
    }

    pub(crate) fn require_pin(&self) -> Result<&str> {
        self.fingerprint.as_deref().filter(|pin| valid_pin(pin))
            .ok_or_else(|| "缺少有效的 SHA256 主机指纹，请先在桌面端核对".into())
    }

    pub fn authorize(&self) -> Result<()> {
        if self.jump_profile_id.is_some() {
            return Err("请校验完整跳板路径后再授权 MCP".into());
        }
        self.authorize_target()
    }

    fn authorize_target(&self) -> Result<()> {
        check_access(self.mcp, self.require_pin().is_ok(), self.auth == Auth::Key)?;
        self.validate()
    }
}

/// Profile mutations take place behind the desktop's mutex. MCP only reads
/// configuration snapshots and appends to the separately locked audit log.
pub struct Store(pub PathBuf);

const COLLECTION_LIMIT: usize = 2 * 1024 * 1024;

fn decode_profiles(bytes: &[u8]) -> Result<Vec<Profile>> {
    const INVALID: &str = "servers.json 格式错误，已保留原文件";
    // Only report positions and known field names. Serde errors can contain input text.
    let rows: Vec<serde_json::Map<String, serde_json::Value>> =
        serde_json::from_slice(bytes).map_err(|e| {
            if e.is_eof() {
                format!("servers.json 格式错误（第 {} 行意外结束），已保留原文件", e.line())
            } else if e.is_syntax() {
                format!("servers.json 格式错误（第 {} 行，第 {} 列），已保留原文件", e.line(), e.column())
            } else {
                INVALID.to_owned()
            }
        })?;
    for (i, row) in rows.iter().enumerate() {
        for field in ["id", "name", "host", "port", "username", "auth"] {
            if !row.contains_key(field) {
                return Err(format!("servers.json 第 {} 条连接缺少字段 {field}，已保留原文件", i + 1));
            }
        }
        // As in v1 backups, auth is a string, never an externally tagged object.
        if !row.get("auth").is_some_and(serde_json::Value::is_string) {
            return Err(format!("servers.json 第 {} 条连接的 auth 须为字符串，已保留原文件", i + 1));
        }
    }
    drop(rows);
    // Decode the original bytes so escaped duplicate keys cannot collapse in a map.
    serde_json::from_slice(bytes).map_err(|_| INVALID.into())
}

impl Store {
    pub fn file(&self) -> PathBuf { self.0.join("servers.json") }

    pub(crate) fn config_name(name: &str) -> bool {
        ["servers.json", "snippets.json", "forwards.json", settings::FILE]
            .iter().any(|s| name.eq_ignore_ascii_case(s))
    }

    pub fn list(&self) -> Result<Vec<Profile>> {
        let Some(bytes) = self.read_collection_bytes(&self.file())? else { return Ok(Vec::new()); };
        let mut rows = decode_profiles(&bytes)?;
        for row in &mut rows {
            row.validate_and_normalize()?;
        }
        Self::validate_links(&rows)?;
        Ok(rows)
    }

    fn validate_links(rows: &[Profile]) -> Result<()> {
        // Check both ends after draft assignment and backup ID remapping.
        for row in rows {
            if !valid_profile_id(&row.id) {
                return Err("servers.json 中的连接 ID 无效或重复".into());
            }
            if row.jump_profile_id.as_deref().is_some_and(|id| !valid_profile_id(id)) {
                return Err("servers.json 中的跳板机连接 ID 无效".into());
            }
        }
        route::validate(rows)
    }

    // Never reorder the store itself, backups or MCP listings by local usage.
    pub fn desktop_profiles(&self) -> Result<Vec<Profile>> {
        use std::cmp::Reverse;
        let mut rows = self.list()?;
        rows.sort_by_cached_key(|p| (Reverse(p.favorite), Reverse(p.last_used_at), p.name.to_lowercase()));
        Ok(rows)
    }

    pub fn set_favorite(&self, id: &str, favorite: bool) -> Result<()> {
        let mut rows = self.list()?;
        let row = rows.iter_mut().find(|p| p.id == id).ok_or("连接不存在")?;
        if row.favorite == favorite { return Ok(()); }
        row.favorite = favorite;
        self.write(&rows)
    }

    fn write(&self, rows: &[Profile]) -> Result<()> {
        // All mutators share this final check, including imports and usage changes.
        for row in rows {
            row.validate()?;
            // Reads allow per-hop diagnostics, but never persist a malformed pin.
            if row.fingerprint.as_deref().is_some_and(|pin| !valid_pin(pin)) {
                return Err("servers.json 中有无效指纹，已保留原文件，请先备份并修复".into());
            }
        }
        Self::validate_links(rows)?;
        self.write_collection(&self.file(), rows)
    }

    fn write_atomic(&self, path: &Path, bytes: &[u8]) -> Result<()> {
        fs::create_dir_all(&self.0).map_err(|_| "创建数据目录失败")?;
        let mut temp = NamedTempFile::new_in(&self.0).map_err(|_| "创建临时文件失败")?;
        temp.write_all(bytes).and_then(|_| temp.as_file().sync_all()).map_err(|_| "写入配置失败")?;
        temp.persist(path).map_err(|_| "保存配置失败")?;
        Ok(())
    }

    fn read_collection<T: serde::de::DeserializeOwned>(&self, path: &Path) -> Result<Vec<T>> {
        let Some(bytes) = self.read_collection_bytes(path)? else { return Ok(Vec::new()); };
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let invalid = || format!("{name} 格式或内容错误，已保留原文件");
        // Reject positional arrays, then decode the original bytes to catch duplicate keys.
        let shape: Vec<serde_json::Value> = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        if !shape.iter().all(serde_json::Value::is_object) { return Err(invalid()); }
        drop(shape);
        serde_json::from_slice(&bytes).map_err(|_| invalid())
    }

    fn read_collection_bytes(&self, path: &Path) -> Result<Option<Vec<u8>>> {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let unreadable = || format!("无法读取 {name}，请检查文件和权限");
        match fs::symlink_metadata(path) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Ok(meta) if meta.is_file() => {}
            _ => return Err(unreadable()),
        }
        let mut bytes = Vec::new();
        fs::File::open(path)
            .and_then(|file| file.take(COLLECTION_LIMIT as u64 + 1).read_to_end(&mut bytes))
            .map_err(|_| unreadable())?;
        if bytes.len() > COLLECTION_LIMIT {
            return Err(format!("{name} 超过 2 MiB 限制，未写入"));
        }
        Ok(Some(bytes))
    }

    fn write_collection<T: Serialize>(&self, path: &Path, rows: &[T]) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(rows).map_err(|_| "数据编码失败")?;
        if bytes.len() > COLLECTION_LIMIT {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            return Err(format!("{name} 超过 2 MiB 限制，未写入"));
        }
        self.write_atomic(path, &bytes)
    }

    pub fn get(&self, id: &str) -> Result<Profile> {
        self.list()?.into_iter().find(|row| row.id == id).ok_or("连接不存在".into())
    }

    pub fn save(&self, row: Profile) -> Result<Profile> {
        let action = if row.id.is_empty() { Action::Create } else { Action::Update };
        let attempted = Target::from(&row);
        let result = self.save_profile(row);
        let target = result.as_ref().map(Target::from).unwrap_or(attempted);
        self.audit().record(&target, action, result.is_ok());
        result
    }

    fn save_profile(&self, mut row: Profile) -> Result<Profile> {
        if row.username.is_empty() { return Err("请填写用户名".into()); }
        // An editor snapshot can be stale and cannot set usage metadata.
        row.clear_usage();
        row.validate_and_normalize()?;
        let mut rows = self.list()?;
        if row.id.is_empty() {
            row.id = uuid::Uuid::new_v4().to_string();
            row.fingerprint = None;
            rows.push(row.clone());
        } else {
            let old = rows.iter_mut().find(|p| p.id == row.id).ok_or("连接不存在")?;
            row.favorite = old.favorite;
            row.last_used_at = old.last_used_at;
            // A form submission cannot change the pin. Moving to a different
            // address always requires a fresh desktop decision.
            let moved = old.host != row.host || old.port != row.port;
            row.fingerprint = if moved { None } else { old.fingerprint.clone() };
            let revoke = moved || old.username != row.username || old.auth != row.auth ||
                old.key_path != row.key_path || old.jump_profile_id != row.jump_profile_id;
            *old = row.clone();
            if revoke {
                row.mcp = false;
                route::revoke(&mut rows, &row.id);
            }
        }
        self.write(&rows)?;
        Ok(row)
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        let mut target = Target::default();
        let result = self.delete_profile(id, &mut target);
        self.audit().record(&target, Action::Delete, result.is_ok());
        result
    }

    fn delete_profile(&self, id: &str, target: &mut Target) -> Result<()> {
        let mut rows = self.list()?;
        let i = rows.iter().position(|p| p.id == id).ok_or("连接不存在")?;
        *target = Target::from(&rows[i]);
        let rules: Vec<_> = self.list_forwards()?.into_iter()
            .filter(|rule| rule.profile_id == id).map(|rule| format!("「{}」", rule.name)).collect();
        if !rules.is_empty() {
            return Err(format!("请先删除引用此连接的转发规则：{}", rules.join("、")));
        }
        if let Some(user) = rows.iter().find(|p| p.jump_profile_id.as_deref() == Some(id)) {
            return Err(format!("「{}」正在使用此跳板机，请先解除引用", user.name));
        }
        rows.remove(i);
        self.delete_with_history(id, || self.write(&rows))
    }

    pub fn pin(&self, original: &Profile, actual: &str) -> Result<Profile> {
        if original.jump_profile_id.is_some() {
            return Err("经跳板机连接前必须先固定目标主机指纹".into());
        }
        if !valid_pin(actual) { return Err("无效的 SHA256 主机指纹".into()); }
        let mut rows = self.list()?;
        let current = rows.iter_mut().find(|p| **p == *original).ok_or("配置已变更，请重连")?;
        if current.fingerprint.is_some() { return Err("已存在主机指纹".into()); }
        current.fingerprint = Some(actual.to_owned());
        let saved = current.clone();
        self.write(&rows)?;
        Ok(saved)
    }
}

pub fn data_root(default: &Path) -> PathBuf {
    std::env::var_os("HARBOR_SSH_DATA").map(PathBuf::from)
        .filter(|path| path.is_absolute()).unwrap_or_else(|| default.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_pin() -> String {
        format!("SHA256:{}", STANDARD_NO_PAD.encode([0u8; 32]))
    }

    #[test]
    fn profiles_are_non_secret_and_bound_to_address() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store(dir.path().into());
        let mut p = db.save(Profile {
            group: String::new(), tags: Vec::new(),
            id: String::new(), name:"开发".into(), host:"localhost".into(), port:22,
            username:"dev".into(), auth:Auth::Password, key_path:None,
            fingerprint:Some("untrusted".into()), jump_profile_id:None, mcp:false,
            favorite: false, last_used_at: None,
        }).unwrap();
        assert!(p.fingerprint.is_none());
        let data: serde_json::Value = serde_json::from_slice(&fs::read(db.file()).unwrap()).unwrap();
        assert!(data[0].get("password").is_none());
        let pin = test_pin();
        let pinned = db.pin(&p, &pin).unwrap();
        let other = format!("SHA256:{}", STANDARD_NO_PAD.encode([1u8; 32]));
        assert!(db.pin(&p, &other).is_err());
        assert!(db.pin(&pinned, &other).is_err());
        p.fingerprint = Some(other);
        p.name = "改名".into();
        assert_eq!(db.save(p.clone()).unwrap().fingerprint.as_deref(), Some(pin.as_str()));
        p.port = 2222;
        assert!(db.save(p.clone()).unwrap().fingerprint.is_none());
        assert!(db.get(&p.id).unwrap().authorize().is_err());
        db.delete(&p.id).unwrap();
        assert!(db.list().unwrap().is_empty());
    }

    fn shared_key_profile(db: &Store) -> Profile {
        db.save(Profile {
            group: String::new(), tags: Vec::new(),
            id: String::new(), name: "Test".into(), host: "example.invalid".into(), port: 22,
            username: "dev".into(), auth: Auth::Key,
            key_path: Some(db.0.join("unused").to_str().unwrap().into()),
            fingerprint: Some(test_pin()), jump_profile_id: None, mcp: true,
            favorite: false, last_used_at: None,
        }).unwrap()
    }

    #[test]
    fn invalid_pins_cannot_be_saved_or_authorized() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store(dir.path().into());
        let p = shared_key_profile(&db);
        assert!(p.fingerprint.is_none());
        assert!(p.authorize().is_err());
        let pin = test_pin();
        for invalid in [
            String::new(), "SHA256:".into(), pin[7..].to_owned(), format!("{pin}="),
            format!("{pin}\n"), pin.replace("SHA256:", "MD5:"), format!("SHA256:{}", "!".repeat(43)),
            format!("SHA256:{}B", "A".repeat(42)),
        ] {
            assert!(db.pin(&p, &invalid).is_err());
            let mut malformed = p.clone();
            malformed.fingerprint = Some(invalid);
            assert!(malformed.require_pin().is_err());
            assert!(malformed.authorize().is_err());
        }
        assert_eq!(db.get(&p.id).unwrap(), p);
        db.pin(&p, &pin).unwrap().authorize().unwrap();
    }

    #[test]
    fn changing_endpoint_or_login_revokes_sharing() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store(dir.path().into());
        for change in ["host", "port", "username", "key"] {
            let p = shared_key_profile(&db);
            let mut p = db.pin(&p, &test_pin()).unwrap();
            p.name = "renamed".into();
            db.save(p.clone()).unwrap().authorize().unwrap();
            match change {
                "host" => p.host = "other.invalid".into(),
                "port" => p.port = 2222,
                "username" => p.username = "other".into(),
                _ => p.key_path = Some(dir.path().join("other").to_str().unwrap().into()),
            }
            let saved = db.save(p).unwrap();
            assert!(!saved.mcp);
            assert_eq!(saved.fingerprint.is_none(), matches!(change, "host" | "port"));
            assert!(db.get(&saved.id).unwrap().authorize().is_err());
        }
    }

    #[test]
    fn stale_confirmation_cannot_pin_an_edited_connection() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store(dir.path().into());
        let before = shared_key_profile(&db);
        let mut edited = before.clone();
        edited.host = "other.invalid".into();
        let saved = db.save(edited).unwrap();
        assert!(db.pin(&before, &test_pin()).is_err());
        assert_eq!(db.get(&before.id).unwrap(), saved);
        assert!(saved.fingerprint.is_none());
        assert!(!saved.mcp);
    }

    #[test]
    fn authorization_requires_a_valid_key_profile() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store(dir.path().into());
        let mut profile = db.pin(&shared_key_profile(&db), &test_pin()).unwrap();
        for key_path in [None, Some("relative".to_string())] {
            profile.key_path = key_path;
            assert!(profile.authorize().is_err());
            assert!(db.save(profile.clone()).is_err());
        }
        profile.auth = Auth::Password;
        profile.key_path = None;
        assert!(profile.authorize().is_err());
        assert!(db.save(profile).is_err());
    }

    #[test]
    fn malformed_file_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store(dir.path().into());
        fs::write(db.file(), b"bad").unwrap();
        assert!(db.delete("missing").is_err());
        assert_eq!(&fs::read(db.file()).unwrap(), b"bad");
    }

    #[test]
    fn write_rechecks_every_candidate_before_replacing_the_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store(dir.path().into());
        let first = shared_key_profile(&db);
        let before = fs::read(db.file()).unwrap();
        let mut second = first.clone();
        second.id = "other".into();
        second.name.clear();
        assert!(db.write(&[first, second]).is_err());
        assert_eq!(fs::read(db.file()).unwrap(), before);
    }

    #[test]
    fn failed_persist_removes_the_temp_file_and_allows_retry() {
        let dir = tempfile::tempdir().unwrap();
        let db = Store(dir.path().into());
        // Force the final rename to fail, independently of filesystem permissions.
        fs::create_dir(db.file()).unwrap();
        assert_eq!(db.write(&[]).unwrap_err(), "保存配置失败");
        assert!(db.file().is_dir());
        assert_eq!(fs::read_dir(&db.0).unwrap().count(), 1);
        fs::remove_dir(db.file()).unwrap();
        db.write(&[]).unwrap();
        assert_eq!(fs::read(db.file()).unwrap(), b"[]");
    }
}

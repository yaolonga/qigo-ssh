use super::{route, Profile, Store};
use crate::audit::{Action, Target};
use ops_core::{valid_text, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    net::IpAddr,
    path::Path,
};
use tempfile::NamedTempFile;

const VERSION: u32 = 1;
const MAX_BYTES: usize = 2 * 1024 * 1024;
const BAD_FORMAT: &str = "备份格式错误。禁止包含密码、口令、其他凭据或未知字段";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Backup {
    version: u32,
    servers: Vec<Profile>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct ImportSummary {
    pub imported: usize,
    pub skipped: usize,
}

pub(super) fn identity(p: &Profile) -> (String, u16, String) {
    let host = p.host.parse::<IpAddr>()
        .map(|ip| ip.to_string())
        .unwrap_or_else(|_| p.host.to_ascii_lowercase());
    (host, p.port, p.username.clone())
}

fn prepare(rows: &mut [Profile]) -> Result<()> {
    for (index, row) in rows.iter_mut().enumerate() {
        // Neither an exported file nor an imported one conveys local permission.
        row.mcp = false;
        row.clear_usage();
        let context = |e: String| format!("第 {} 条连接校验失败：{e}", index + 1);
        row.validate_and_normalize().map_err(context)?;
        if row.fingerprint.is_some() {
            row.require_pin().map_err(context)?;
        }
    }
    Ok(())
}

fn read_backup(path: &Path) -> Result<Vec<Profile>> {
    let meta = fs::symlink_metadata(path).map_err(|_| "无法读取备份文件信息")?;
    if !meta.is_file() { return Err("请选择普通 JSON 文件".into()); }
    let file = fs::File::open(path).map_err(|_| "无法打开备份文件")?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|_| "读取备份失败")?;
    if bytes.len() > MAX_BYTES { return Err("备份文件超过 2 MiB 限制".into()); }

    // Serde also accepts positional arrays for structs. Only allow JSON objects.
    // Decode from the original bytes below so duplicate keys are rejected too.
    let shape: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| BAD_FORMAT)?;
    if shape.get("version").and_then(|v| v.as_u64()) != Some(VERSION.into()) {
        return Err("不支持的备份版本，仅接受版本 1".into());
    }
    let rows = shape["servers"].as_array().ok_or(BAD_FORMAT)?;
    if rows.iter().any(|row| !row.is_object() || !row["auth"].is_string()
        || row.get("favorite").is_some() || row.get("lastUsedAt").is_some()) {
        return Err(BAD_FORMAT.into());
    }
    drop(shape);
    let mut backup: Backup = serde_json::from_slice(&bytes).map_err(|_| BAD_FORMAT)?;
    prepare(&mut backup.servers)?;
    Ok(backup.servers)
}

impl Store {
    pub fn export_backup(&self, path: &Path) -> Result<usize> {
        let result = self.write_backup(path);
        self.audit().record(&Target::default(), Action::Export(result.as_ref().ok().copied()), result.is_ok());
        result
    }

    fn write_backup(&self, path: &Path) -> Result<usize> {
        // Even an empty store must never be initialized with the backup envelope.
        if self.audit().reserved(path) { return Err("不能将备份保存到审计日志文件".into()); }
        if self.metrics_reserved(path) { return Err("不能将备份保存到指标历史或告警设置位置".into()); }
        let parent = path.parent().ok_or("保存路径无效")?;
        if path.file_name().and_then(|s| s.to_str()).is_some_and(Self::config_name) {
            let root = self.0.canonicalize().unwrap_or_else(|_| self.0.clone());
            if parent == self.0 || parent.canonicalize().is_ok_and(|dir| dir == root) {
                return Err("不能将备份保存到本机连接配置、命令片段、转发规则或应用设置文件".into());
            }
        }
        let mut servers = self.list()?;
        prepare(&mut servers)?;
        let count = servers.len();
        let bytes = serde_json::to_vec(&Backup { version: VERSION, servers })
            .map_err(|_| "备份编码失败")?;
        if bytes.len() > MAX_BYTES { return Err("备份文件超过 2 MiB 限制".into()); }
        let mut temp = NamedTempFile::new_in(parent).map_err(|_| "无法创建备份临时文件")?;
        temp.write_all(&bytes).and_then(|_| temp.as_file().sync_all())
            .map_err(|_| "写入备份失败")?;
        temp.persist_noclobber(path).map_err(|_| "文件已存在或无法保存，请选择新文件名")?;
        Ok(count)
    }

    pub fn import_backup(&self, path: &Path) -> Result<ImportSummary> {
        let result = self.merge_backup(path);
        self.audit().record(&Target::default(), Action::Import(result.as_ref().ok()), result.is_ok());
        result
    }

    fn merge_backup(&self, path: &Path) -> Result<ImportSummary> {
        // Validate even entries that will ultimately be skipped. Write only once.
        let incoming = read_backup(path)?;
        let total = incoming.len();
        let mut rows = self.list()?;
        let local: HashSet<_> = rows.iter().map(|p| p.id.clone()).collect();
        let mut used = local.clone();
        let mut seen: HashMap<_, _> = rows.iter().map(|p| (identity(p), p.id.clone())).collect();
        let mut source = HashMap::new();
        let mut destinations = Vec::with_capacity(total);
        let mut additions = Vec::new();
        // Resolve IDs before links, including forward references and aliases
        // that will be skipped because the same login already exists.
        for (i, row) in incoming.iter().enumerate() {
            let id = seen.entry(identity(row)).or_insert_with(|| {
                let mut id = row.id.clone();
                while !valid_text(&id, 128) || !used.insert(id.clone()) {
                    id = uuid::Uuid::new_v4().to_string();
                }
                additions.push(i);
                id
            });
            destinations.push(id.clone());
            source.entry(row.id.as_str()).and_modify(|index| *index = None).or_insert(Some(i));
        }
        let mut links = Vec::with_capacity(total);
        for (index, row) in incoming.iter().enumerate() {
            links.push(match row.jump_profile_id.as_deref() {
                None => None,
                Some(id) => match source.get(id) {
                    Some(Some(i)) => Some(*i),
                    Some(None) => return Err("备份中被引用的跳板机 ID 重复，无法确定引用".into()),
                    None if local.contains(id) => None,
                    None => return Err(route::missing_jump(index)),
                },
            });
        }
        route::check_cycles(&links)?;
        let imported = additions.len();
        for i in additions {
            let mut row = incoming[i].clone();
            row.id = destinations[i].clone();
            if let Some(jump) = links[i] {
                row.jump_profile_id = Some(destinations[jump].clone());
            }
            rows.push(row);
        }
        // Deduplication can collapse separate vertices into a cycle.
        if imported > 0 { self.write(&rows)?; }
        Ok(ImportSummary { imported, skipped: total - imported })
    }
}

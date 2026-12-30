use super::Store;
use ops_core::{valid_text, validate_host_port, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    path::PathBuf,
};
use uuid::Uuid;

const MISSING: &str = "转发规则不存在";

#[derive(PartialEq, Eq, Hash)]
enum ListenKey<'a> {
    Local(SocketAddr),
    Remote(&'a str, u16),
}

impl ListenKey<'_> {
    fn duplicate(&self) -> &'static str {
        match self {
            Self::Local(_) => "本地监听地址和端口已被其他转发规则使用",
            Self::Remote(..) => "此连接的服务器监听端口已被其他远程转发规则使用",
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ForwardKind {
    #[default]
    Local,
    Dynamic,
    Remote,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ForwardRule {
    pub id: String,
    pub profile_id: String,
    pub name: String,
    #[serde(rename = "type", default)]
    pub kind: ForwardKind,
    // The local endpoint is the destination for -R and the listener for -L/-D.
    pub local_host: String,
    pub local_port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_port: Option<u16>,
}

impl ForwardRule {
    pub(crate) fn local_addr(&self) -> Result<SocketAddr> {
        if self.local_port == 0 {
            let label = if self.kind == ForwardKind::Remote { "本机目标端口" } else { "本地端口" };
            return Err(format!("{label}必须在 1–65535 之间"));
        }
        // Neither a listener nor a local destination may depend on DNS or hosts files.
        let ip = match self.local_host.as_str() {
            "127.0.0.1" | "localhost" => Ipv4Addr::LOCALHOST.into(),
            "::1" => Ipv6Addr::LOCALHOST.into(),
            _ if self.kind == ForwardKind::Remote => return Err(
                "本机目标仅允许回环地址 127.0.0.1、::1 或 localhost，禁止通过远程转发访问局域网其他主机".into()
            ),
            _ => return Err("仅允许监听回环地址 127.0.0.1、::1 或 localhost，禁止对外监听".into()),
        };
        Ok(SocketAddr::new(ip, self.local_port))
    }

    pub(crate) fn remote_listener(&self) -> Result<SocketAddr> {
        if self.kind != ForwardKind::Remote || self.target_host.is_some() || self.target_port.is_some() {
            return Err("远程转发只能指定服务器监听端口和本机目标".into());
        }
        let port = self.remote_port.filter(|p| *p != 0).ok_or("服务器监听端口必须在 1–65535 之间")?;
        Ok(SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
    }

    pub(crate) fn destination(&self) -> Result<Option<(&str, u16)>> {
        if self.remote_port.is_some() {
            return Err("仅远程转发可设置服务器监听端口".into());
        }
        match (self.kind, self.target_host.as_deref(), self.target_port) {
            (ForwardKind::Local, Some(host), Some(port)) => {
                validate_host_port(host, port).map_err(|_| "请填写有效的目标主机和端口（1–65535）")?;
                Ok(Some((host, port)))
            }
            (ForwardKind::Local, _, _) => Err("本地转发必须填写目标主机和端口".into()),
            (ForwardKind::Dynamic, None, None) => Ok(None),
            (ForwardKind::Dynamic, _, _) => Err("动态转发不能设置固定目标".into()),
            (ForwardKind::Remote, _, _) => Err("远程转发不能在本机监听".into()),
        }
    }

    fn validate(&self) -> Result<ListenKey<'_>> {
        if !valid_text(&self.name, 128) || self.name.contains(['\u{2028}', '\u{2029}']) {
            return Err("规则名称不能为空，限单行 128 个 UTF-8 字节".into());
        }
        let local = self.local_addr()?;
        if self.kind == ForwardKind::Remote {
            Ok(ListenKey::Remote(&self.profile_id, self.remote_listener()?.port()))
        } else {
            self.destination()?;
            Ok(ListenKey::Local(local))
        }
    }
}

impl Store {
    pub(super) fn forwards_file(&self) -> PathBuf {
        self.0.join("forwards.json")
    }

    pub fn list_forwards(&self) -> Result<Vec<ForwardRule>> {
        let rows: Vec<ForwardRule> = self.read_collection(&self.forwards_file())?;
        if rows.is_empty() { return Ok(rows); }
        let owners: HashSet<_> = self.list()?.into_iter().map(|p| p.id).collect();
        let mut ids = HashSet::new();
        let mut endpoints = HashSet::new();
        for row in &rows {
            let invalid = |reason: &str| format!("forwards.json 内容错误，已保留原文件：{reason}");
            let id = Uuid::parse_str(&row.id).map_err(|_| invalid("规则 ID 无效"))?;
            if id.is_nil() || id.to_string() != row.id || !ids.insert(id) {
                return Err(invalid("规则 ID 无效或重复"));
            }
            if !owners.contains(&row.profile_id) { return Err(invalid("所属连接不存在")); }
            let key = row.validate().map_err(|e| invalid(&e))?;
            let duplicate = key.duplicate();
            if !endpoints.insert(key) {
                return Err(invalid(duplicate));
            }
        }
        Ok(rows)
    }

    pub fn save_forward(&self, mut rule: ForwardRule) -> Result<ForwardRule> {
        let key = rule.validate()?;
        self.get(&rule.profile_id)?;
        let mut rows = self.list_forwards()?;
        for other in &rows {
            if other.id != rule.id && other.validate()? == key {
                return Err(key.duplicate().into());
            }
        }
        if rule.id.is_empty() {
            rule.id = Uuid::new_v4().to_string();
            rows.push(rule.clone());
        } else {
            let old = rows.iter_mut().find(|r| r.id == rule.id).ok_or(MISSING)?;
            if old.profile_id != rule.profile_id { return Err("不能更改转发规则的所属连接".into()); }
            *old = rule.clone();
        }
        self.write_collection(&self.forwards_file(), &rows)?;
        Ok(rule)
    }

    pub fn delete_forward(&self, id: &str) -> Result<()> {
        let mut rows = self.list_forwards()?;
        let index = rows.iter().position(|r| r.id == id).ok_or(MISSING)?;
        rows.remove(index);
        self.write_collection(&self.forwards_file(), &rows)
    }
}

use super::{Auth, Profile, Store};
use ops_core::Result;
use serde::Serialize;
use std::collections::HashMap;

// Each vertex has at most one parent. Walk each edge once without recursion,
// including disconnected components and long chains from backup files.
pub(super) fn check_cycles(links: &[Option<usize>]) -> Result<()> {
    let mut state = vec![0; links.len()];
    let mut path = Vec::new();
    for start in 0..links.len() {
        let mut next = Some(start);
        while let Some(i) = next {
            match state[i] {
                2 => break,
                1 => return Err("跳板机连接存在循环引用".into()),
                _ => {}
            }
            if links[i] == Some(i) { return Err("不能将连接自身设为跳板机".into()); }
            state[i] = 1;
            path.push(i);
            next = links[i];
        }
        for i in path.drain(..) { state[i] = 2; }
    }
    Ok(())
}

// A broken snapshot or backup can contain private text even in a display name.
pub(super) fn missing_jump(index: usize) -> String {
    format!("第 {} 条连接引用的跳板机不存在", index + 1)
}

pub(super) fn validate(rows: &[Profile]) -> Result<()> {
    let mut ids = HashMap::new();
    for (i, row) in rows.iter().enumerate() {
        if row.id.is_empty() || ids.insert(&row.id, i).is_some() {
            return Err("servers.json 中的连接 ID 无效或重复".into());
        }
    }
    let mut links = Vec::with_capacity(rows.len());
    for (i, row) in rows.iter().enumerate() {
        links.push(match &row.jump_profile_id {
            Some(id) => Some(*ids.get(id).ok_or_else(|| missing_jump(i))?),
            None => None,
        });
    }
    check_cycles(&links)
}

// A changed login or route invalidates grants for every target using that login.
pub(super) fn revoke(rows: &mut [Profile], id: &str) {
    let mut dependents = HashMap::<&str, Vec<usize>>::new();
    let mut pending = Vec::new();
    for (i, row) in rows.iter().enumerate() {
        if row.id == id { pending.push(i); }
        if let Some(parent) = &row.jump_profile_id {
            dependents.entry(parent).or_default().push(i);
        }
    }
    let mut affected = Vec::new();
    while let Some(i) = pending.pop() {
        affected.push(i);
        if let Some(children) = dependents.remove(rows[i].id.as_str()) {
            pending.extend(children);
        }
    }
    for i in affected { rows[i].mcp = false; }
}

/// One validated store snapshot, ordered from the first TCP peer to the target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Route(Vec<Profile>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedProfile {
    #[serde(flatten)]
    pub profile: Profile,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_warning: Option<String>,
}

impl Route {
    fn from_rows(rows: &[Profile], id: &str) -> Result<Self> {
        let index = rows.iter().map(|p| (p.id.as_str(), p)).collect();
        Self::resolve(&index, id)
    }

    fn resolve(index: &HashMap<&str, &Profile>, id: &str) -> Result<Self> {
        let mut row = *index.get(id).ok_or("连接不存在")?;
        let mut hops = vec![row.clone()];
        while let Some(parent) = &row.jump_profile_id {
            row = *index.get(parent.as_str()).ok_or("跳板机不存在")?;
            hops.push(row.clone());
        }
        hops.reverse();
        Ok(Self(hops))
    }

    pub fn profiles(&self) -> &[Profile] { &self.0 }
    pub fn target(&self) -> &Profile { self.0.last().expect("route includes target") }

    // A star click or another successful login during authentication can
    // change usage. Compare every other field of every hop, including pins.
    pub fn matches_profiles(&self, expected: &[Profile]) -> bool {
        self.0.len() == expected.len() && self.0.iter().zip(expected).all(|(p, old)| {
            p == old || *p == Profile {
                favorite: p.favorite, last_used_at: p.last_used_at, ..old.clone()
            }
        })
    }

    fn location(&self, i: usize) -> String {
        if i + 1 == self.0.len() { "目标主机".into() }
        else { format!("跳板机（第 {} 跳）", i + 1) }
    }

    pub(crate) fn label(&self, i: usize) -> String {
        let location = self.location(i);
        let name = &self.0[i].name;
        // Keep simple labels, but don't interpolate URIs, assignments or free text into errors.
        if name.chars().all(|c| c.is_alphanumeric() || matches!(c, '.' | '_' | '-')) {
            format!("{location}「{name}」")
        } else {
            location
        }
    }

    pub(crate) fn require_logins(&self) -> Result<()> {
        if let Some(i) = self.0.iter().position(|p| p.username.is_empty()) {
            // MCP authorization can fail on a hop that was never shared.
            return Err(format!("{}缺少用户名，请先编辑连接补填", self.location(i)));
        }
        Ok(())
    }

    pub fn require_pins(&self) -> Result<()> {
        self.require_logins()?;
        for (i, row) in self.0.iter().enumerate() {
            row.require_pin().map_err(|e| format!("{}：{e}", self.label(i)))?;
        }
        Ok(())
    }

    // Only a first direct login can supply a new pin. In particular the IPC
    // fingerprint cannot substitute for a missing stored pin on a jumped route.
    pub fn confirmed(&self, fingerprint: String) -> Result<Self> {
        let mut pinned = self.clone();
        if let [direct] = pinned.0.as_mut_slice() {
            if direct.fingerprint.is_none() { direct.fingerprint = Some(fingerprint); }
        }
        pinned.require_pins()?;
        Ok(pinned)
    }

    pub fn authorize(&self) -> Result<()> {
        self.require_logins()?;
        self.target().authorize_target().map_err(|e| format!("目标主机：{e}"))?;
        for (i, hop) in self.0[..self.0.len() - 1].iter().enumerate() {
            if hop.auth != Auth::Key || hop.require_pin().is_err() {
                return Err(format!("MCP 未授权：跳板机（第 {} 跳）必须使用私钥认证并固定 SHA256 指纹", i + 1));
            }
        }
        Ok(())
    }
}

impl Store {
    pub fn route(&self, id: &str) -> Result<Route> {
        Route::from_rows(&self.list()?, id)
    }

    /// Called under the desktop store lock after both SSH logins and PTY open.
    /// First trust and time are committed together. For an already pinned route
    /// a failed timestamp write alone must not tear down a working session.
    pub fn record_terminal_open(&self, original: &Route, actual: &str, now_ms: u64) -> Result<ConnectedProfile> {
        let mut rows = self.list()?;
        let id = &original.target().id;
        let current = Route::from_rows(&rows, id)?;
        if !current.matches_profiles(original.profiles()) {
            return Err("连接路径已变更，请重试".into());
        }
        let confirmed = current.confirmed(actual.to_owned())?;
        if confirmed.target().require_pin()? != actual { return Err("主机指纹不匹配".into()); }
        let row = rows.iter_mut().find(|p| p.id == *id).ok_or("连接不存在")?;
        row.fingerprint = confirmed.target().fingerprint.clone();
        row.last_used_at = Some(now_ms);
        row.validate()?;
        let profile = row.clone();
        match self.write(&rows) {
            Ok(()) => Ok(ConnectedProfile { profile, usage_warning: None }),
            Err(e) if current.target().fingerprint.is_some() => Ok(ConnectedProfile {
                profile: current.target().clone(),
                usage_warning: Some(format!("已连接，最近使用时间保存失败：{e}")),
            }),
            Err(e) => Err(e),
        }
    }

    pub fn shared_profiles(&self) -> Result<Vec<Profile>> {
        let rows = self.list()?;
        let index = rows.iter().map(|p| (p.id.as_str(), p)).collect();
        let mut shared = Vec::new();
        for p in rows.iter().filter(|p| p.mcp) {
            if Route::resolve(&index, &p.id)?.authorize().is_ok() {
                shared.push(p.clone());
            }
        }
        Ok(shared)
    }
}

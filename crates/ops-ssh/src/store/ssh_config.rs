//! The desktop keeps one parsed snapshot. IPC can change only the selection
//! and conflict policy. Each new plan invalidates the previous confirmation.
mod parser;

use super::{backup::identity, Auth, ImportSummary, Profile, Store};
use crate::audit::{Action, Target};
use ops_core::Result;
use parser::{Host, Parsed};
use serde::Serialize;
use std::{cmp::Reverse, collections::{BinaryHeap, HashMap, HashSet}, path::Path};
use uuid::Uuid;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub line: usize,
    pub name: String,
    pub aliases: Vec<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub key: bool,
    pub jump: Option<String>,
    pub warnings: Vec<String>,
    pub requested: bool,
    pub blocked: Option<&'static str>,
    #[serde(skip)]
    jump_id: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct Preview {
    pub token: String,
    pub total: usize,
    pub rename: bool,
    pub rows: Vec<Row>,
    pub warnings: Vec<String>,
}

pub struct Import {
    snapshot: Vec<Profile>,
    parsed: Parsed,
    token: String,
    additions: Vec<Profile>,
}

#[derive(Clone, Copy)]
enum Hop { Saved(usize), Batch(usize) }

type Names = HashMap<String, Option<usize>>;

fn index(names: &mut Names, name: &str, i: usize) {
    let found = names.entry(name.to_lowercase()).or_insert(Some(i));
    if *found != Some(i) { *found = None; }
}

fn resolve(value: &str, batch: &Names, saved: &Names, addresses: &Names, hosts: &[Host], local: &[Profile])
    -> std::result::Result<Hop, &'static str>
{
    const BAD: &str = "ProxyJump 仅支持单个连接别名，可附匹配的用户名和端口";
    if value.contains(',') { return Err(BAD); }
    let (user, target) = match value.split_once('@') {
        Some((u, t)) if !u.is_empty() => (Some(u), t),
        Some(_) => return Err(BAD),
        None => (None, value),
    };
    let (alias, port) = match target.split_once(':') {
        Some((a, p)) => (a, Some(parser::port(p).ok_or(BAD)?)),
        None => (target, None),
    };
    let key = alias.to_lowercase();
    let (hop, p) = match (batch.get(&key), saved.get(&key).or_else(|| addresses.get(&key))) {
        (Some(Some(i)), _) => (Hop::Batch(*i), &hosts[*i].profile),
        (None, Some(Some(i))) => (Hop::Saved(*i), &local[*i]),
        (None, None) => return Err("ProxyJump 引用的跳板机不存在，已跳过以免直连"),
        _ => return Err("ProxyJump 别名对应多个连接，无法确定跳板机"),
    };
    if user.is_some_and(|u| u != p.username) || port.is_some_and(|n| n != p.port) {
        return Err("ProxyJump 的用户名或端口与跳板机不符");
    }
    Ok(hop)
}

// Decide each parent before its dependents, preferring file order among
// ready rows. A blocked route must not reserve a name or target. Unreached
// components lead into cycles. No recursion even on long forward references.
fn dependency_order(rows: &mut [Row], links: &[Option<usize>]) -> Vec<usize> {
    let mut dependents = vec![Vec::new(); rows.len()];
    let mut ready = BinaryHeap::new();
    let mut order = Vec::with_capacity(rows.len());
    let mut reached = vec![false; rows.len()];
    for (i, &link) in links.iter().enumerate() {
        if let Some(parent) = link { dependents[parent].push(i); }
        else { ready.push(Reverse(i)); }
    }
    while let Some(Reverse(i)) = ready.pop() {
        reached[i] = true;
        order.push(i);
        ready.extend(dependents[i].iter().copied().map(Reverse));
    }
    for (row, ok) in rows.iter_mut().zip(reached) {
        if !ok {
            row.blocked = Some("ProxyJump 路径含循环引用，已跳过");
            row.jump = Some("循环引用".into());
        }
    }
    order
}

fn renamed(base: &str, names: &HashSet<String>, next: &mut HashMap<String, usize>) -> String {
    let cursor = next.entry(base.to_lowercase()).or_insert(0);
    loop {
        *cursor += 1;
        let suffix = format!(" ({cursor})");
        let prefix = &base[..base.floor_char_boundary(128 - suffix.len())];
        let name = format!("{prefix}{suffix}");
        if !names.contains(&name.to_lowercase()) { return name; }
    }
}

impl Import {
    pub fn open(db: &Store, path: &Path, home: Option<&Path>) -> Result<Self> {
        let parsed = parser::read(path, home)?;
        let snapshot = db.list()?;
        Ok(Self { snapshot, parsed, token: String::new(), additions: vec![] })
    }

    pub fn matches(&self, token: &str) -> bool { !token.is_empty() && self.token == token }

    pub fn preview(&mut self, selected: Option<&[usize]>, rename: bool) -> Result<Preview> {
        let hosts = &self.parsed.hosts;
        let wanted: HashSet<_> = selected.unwrap_or_default().iter().copied().collect();
        if selected.is_some_and(|s| s.len() != wanted.len() || s.iter().any(|&i| i >= hosts.len())) {
            return Err("勾选项无效，请重新预览".into());
        }
        let mut saved = Names::new();
        let mut batch = Names::new();
        let mut addresses = Names::new();
        let mut existing = HashMap::new();
        for (i, p) in self.snapshot.iter().enumerate() {
            index(&mut saved, &p.name, i);
            index(&mut addresses, &p.host, i);
            existing.entry(identity(p)).and_modify(|v| *v = None).or_insert(Some(i));
        }
        for (i, host) in hosts.iter().enumerate() {
            for name in &host.aliases { index(&mut batch, name, i); }
        }

        let mut rows = Vec::with_capacity(hosts.len());
        let mut links = vec![None; hosts.len()];
        for (i, host) in hosts.iter().enumerate() {
            let p = &host.profile;
            let mut row = Row {
                line: host.line, name: p.name.clone(), aliases: host.aliases[1..].to_vec(),
                host: p.host.clone(), port: p.port, username: p.username.clone(), key: p.auth == Auth::Key,
                jump: None, jump_id: None, warnings: host.warnings.clone(),
                requested: selected.is_none() || wanted.contains(&i),
                blocked: host.invalid.then_some("配置无效，已跳过"),
            };
            if let Some(value) = &host.jump {
                match resolve(value, &batch, &saved, &addresses, hosts, &self.snapshot) {
                    Ok(Hop::Batch(parent)) => links[i] = Some(parent),
                    Ok(Hop::Saved(j)) => row.via_saved(&self.snapshot[j]),
                    Err(reason) => {
                        row.jump = Some(if ops_core::validate_host_port(value, 22).is_ok() {
                            format!("{value}（未解析）")
                        } else { "未解析".into() });
                        row.blocked = Some(reason);
                    }
                }
            }
            rows.push(row);
        }

        let mut names: HashSet<_> = saved.into_keys().collect();
        let mut targets: HashSet<_> = existing.keys().cloned().collect();
        let mut suffixes = HashMap::new();
        let mut reuse = vec![None; hosts.len()];
        for i in dependency_order(&mut rows, &links) {
            if let Some(parent) = links[i] {
                if let Some(j) = reuse[parent] {
                    rows[i].via_saved(&self.snapshot[j]);
                } else {
                    rows[i].jump = Some(format!("{}（本批）", rows[parent].name));
                    if rows[parent].requested && rows[parent].blocked.is_none() {
                        rows[i].jump_id = Some(hosts[parent].profile.id.clone());
                    } else {
                        rows[i].blocked.get_or_insert("所需跳板机未勾选或不可导入，已跳过以免直连");
                    }
                }
            }
            let row = &mut rows[i];
            if row.blocked.is_some() || !row.requested { continue; }
            let target = identity(&hosts[i].profile);
            let conflict = match (names.contains(&row.name.to_lowercase()), targets.contains(&target)) {
                (true, true) => "名称和登录目标均重复",
                (true, false) => "连接名称重复",
                (false, true) => "地址、端口和用户名重复",
                (false, false) => "",
            };
            if !conflict.is_empty() {
                if !rename {
                    row.blocked = Some(conflict);
                    // Reuse only a unique, equivalent direct login, never an
                    // unrelated same-name host or a different jump path.
                    if let Some(&Some(j)) = existing.get(&target) {
                        if hosts[i].jump.is_none() && self.snapshot[j].jump_profile_id.is_none() {
                            reuse[i] = Some(j);
                        }
                    }
                    continue;
                }
                row.warnings.push(format!("{conflict}，已从「{}」自动重命名", row.name));
                row.name = renamed(&row.name, &names, &mut suffixes);
            }
            names.insert(row.name.to_lowercase());
            targets.insert(target);
        }

        self.additions = rows.iter().zip(hosts).filter(|(row, _)| row.requested && row.blocked.is_none())
            .map(|(row, host)| Profile {
                name: row.name.clone(), jump_profile_id: row.jump_id.clone(), ..host.profile.clone()
            }).collect();
        self.token = Uuid::new_v4().to_string();
        Ok(Preview {
            token: self.token.clone(), total: self.parsed.total, rename,
            rows, warnings: self.parsed.warnings.clone(),
        })
    }

    pub fn confirm(&mut self, db: &Store, token: &str) -> Result<ImportSummary> {
        if !self.matches(token) { return Err("预览已失效，请重新选择文件".into()); }
        let result = self.commit(db);
        let names = if result.is_ok() {
            self.token.clear();
            self.additions.iter().map(|p| p.name.clone()).collect::<Vec<_>>()
        } else { vec![] };
        db.audit().record(&Target::default(), Action::ImportSshConfig {
            names: &names, skipped: self.parsed.total - names.len(),
        }, result.is_ok());
        result
    }

    fn commit(&self, db: &Store) -> Result<ImportSummary> {
        let mut rows = db.list()?;
        if rows != self.snapshot { return Err("连接列表已变更，请重新选择文件并核对预览".into()); }
        for p in &self.additions { p.validate()?; }
        let imported = self.additions.len();
        if imported > 0 {
            rows.extend_from_slice(&self.additions);
            db.write(&rows)?;
        }
        Ok(ImportSummary { imported, skipped: self.parsed.total - imported })
    }
}

impl Row {
    fn via_saved(&mut self, p: &Profile) {
        self.jump = Some(format!("{}（已有）", p.name));
        self.jump_id = Some(p.id.clone());
    }
}

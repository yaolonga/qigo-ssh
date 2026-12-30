//! Desktop only. Neither MCP status calls nor configuration backups use these files.
use super::Store;
use crate::audit::{Action, Target};
use ops_core::{status::Status, Result};
use serde::{Deserialize, Serialize};
use std::{fs, io::ErrorKind, path::Path};

mod history;
pub use history::{History, Trend, MAX_SAMPLES, WEEK_MS};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub cpu: f64,
    pub memory_used: u64,
    pub memory_total: u64,
    pub disk_used: u64,
    pub disk_total: u64,
    pub load: [f64; 3],
    pub uptime: u64,
}

impl From<Status> for Snapshot {
    fn from(s: Status) -> Self {
        Self {
            cpu: s.cpu, memory_used: s.memory_used, memory_total: s.memory_total,
            disk_used: s.disk_used, disk_total: s.disk_total, load: s.load, uptime: s.uptime,
        }
    }
}

impl Snapshot {
    fn valid(&self) -> bool {
        (0.0..=100.0).contains(&self.cpu) &&
            self.memory_total > 0 && self.memory_used <= self.memory_total &&
            self.disk_total > 0 && self.disk_used <= self.disk_total &&
            self.load.iter().all(|x| x.is_finite() && *x >= 0.0)
    }

    fn values(&self) -> [f64; 3] {
        [self.cpu, 100.0 * self.memory_used as f64 / self.memory_total as f64,
         100.0 * self.disk_used as f64 / self.disk_total as f64]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Limit {
    pub enabled: bool,
    pub percent: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Thresholds {
    pub cpu: Limit,
    pub memory: Limit,
    pub disk: Limit,
}

impl Default for Thresholds {
    fn default() -> Self {
        let limit = Limit { enabled: true, percent: 90 };
        Self { cpu: limit, memory: limit, disk: limit }
    }
}

impl Thresholds {
    fn limits(self) -> [Limit; 3] { [self.cpu, self.memory, self.disk] }

    pub fn validate(self) -> Result<()> {
        if !self.limits().iter().all(|limit| (1..=100).contains(&limit.percent)) {
            return Err("告警阈值必须为 1 到 100 的整数".into());
        }
        Ok(())
    }
}

const SETTINGS: &str = "metrics-settings.json";
const HISTORY: &str = "metrics-history";
const INVALID_SETTINGS: &str = "告警设置损坏，已保留原文件。请修复或重置告警设置";

impl Store {
    pub fn metrics_reserved(&self, path: &Path) -> bool {
        let Some(parent) = path.parent() else { return false };
        let root = self.0.canonicalize().unwrap_or_else(|_| self.0.clone());
        let parent = parent.canonicalize().unwrap_or_else(|_| parent.to_owned());
        parent.join(path.file_name().unwrap_or_default()).strip_prefix(root).ok()
            .and_then(|p| p.iter().next()).and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case(SETTINGS) || s.eq_ignore_ascii_case(HISTORY))
    }

    pub fn thresholds(&self) -> Result<Thresholds> {
        let path = self.0.join(SETTINGS);
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Thresholds::default()),
            Ok(m) if m.is_file() && m.len() <= 4096 => {}
            Ok(_) => return Err(INVALID_SETTINGS.into()),
            Err(_) => return Err("无法读取告警设置，请检查文件权限".into()),
        }
        let bytes = fs::read(path).map_err(|_| "无法读取告警设置，请检查文件权限")?;
        // Serde also accepts positional arrays. The on-disk schema only uses objects.
        if bytes.contains(&b'[') { return Err(INVALID_SETTINGS.into()); }
        let thresholds: Thresholds = serde_json::from_slice(&bytes).map_err(|_| INVALID_SETTINGS)?;
        thresholds.validate().map_err(|_| INVALID_SETTINGS)?;
        Ok(thresholds)
    }

    pub fn save_thresholds(&self, thresholds: Thresholds) -> Result<()> {
        thresholds.validate()?;
        self.thresholds()?;
        self.write_thresholds(thresholds)
    }

    pub fn reset_thresholds(&self) -> Result<()> {
        self.write_thresholds(Thresholds::default())
    }

    fn write_thresholds(&self, thresholds: Thresholds) -> Result<()> {
        let bytes = serde_json::to_vec(&thresholds).map_err(|_| "告警设置编码失败")?;
        self.write_atomic(&self.0.join(SETTINGS), &bytes).map_err(|_| "保存告警设置失败".into())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Metric { Cpu, Memory, Disk }

impl Metric {
    pub fn label(self) -> &'static str {
        match self { Self::Cpu => "CPU", Self::Memory => "内存", Self::Disk => "磁盘" }
    }
}

#[derive(Debug, Serialize)]
pub struct Change {
    pub metric: Metric,
    pub threshold: u8,
    pub value: f64,
    pub high: bool,
}

#[derive(Default)]
pub struct Alerts([bool; 3]);

impl Alerts {
    pub fn disable_unchecked(&mut self, settings: Thresholds) {
        for (high, limit) in self.0.iter_mut().zip(settings.limits()) {
            if !limit.enabled { *high = false; }
        }
    }

    pub fn observe(&mut self, settings: Thresholds, snapshot: &Snapshot) -> Result<Vec<Change>> {
        settings.validate()?;
        if !snapshot.valid() { return Err("指标样本无效".into()); }
        self.disable_unchecked(settings);
        let mut changes = Vec::new();
        let values = snapshot.values();
        for (i, limit) in settings.limits().iter().enumerate() {
            let value = values[i];
            let high = limit.enabled && value > f64::from(limit.percent);
            if high != self.0[i] {
                self.0[i] = high;
                let metric = [Metric::Cpu, Metric::Memory, Metric::Disk][i];
                changes.push(Change { metric, threshold: limit.percent, value, high });
            }
        }
        Ok(changes)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    #[serde(flatten)]
    pub snapshot: Snapshot,
    pub timestamp: u64,
    pub changes: Vec<Change>,
    pub high: [bool; 3],
    pub history_error: Option<String>,
    pub alert_error: Option<String>,
}

/// One monitor per connected profile. A failed journal, history file or settings
/// file must not turn a successful SSH sample into a failed refresh.
#[derive(Default)]
pub struct Monitor {
    pub history: History,
    pub alerts: Alerts,
}

impl Monitor {
    pub fn record(&mut self, db: &Store, id: &str, target: &Target, timestamp: u64, snapshot: Snapshot) -> Reading {
        let history_error = self.history.append(db, id, timestamp, &snapshot).err();
        let result = db.thresholds().and_then(|settings| self.alerts.observe(settings, &snapshot));
        let (changes, alert_error) = match result {
            Ok(changes) => (changes, None),
            Err(e) => (vec![], Some(e)),
        };
        for change in &changes {
            db.audit().record(target, Action::Metric(change), !change.high);
        }
        Reading {
            snapshot, timestamp, changes, history_error,
            high: if alert_error.is_none() { self.alerts.0 } else { [false; 3] }, alert_error,
        }
    }
}

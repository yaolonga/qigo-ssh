use super::{Snapshot, Store, HISTORY};
use ops_core::Result;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    time::SystemTime,
};

const HOUR_MS: u64 = 3_600_000;
pub const WEEK_MS: u64 = 168 * HOUR_MS;
pub const MAX_SAMPLES: usize = 100_800;
const BLOCK: usize = 720;
const MAX_BYTES: u64 = 512 * 1024;
const INVALID: &str = "指标历史损坏，已保留原文件。请修复或清空重建";
const READ: &str = "无法读取指标历史，请检查文件和权限";
const WRITE: &str = "写入指标历史失败，请检查磁盘空间和权限";
const CLEAR: &str = "清理指标历史失败，请检查文件和权限";

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Sample {
    timestamp: u64,
    snapshot: Snapshot,
}

struct Block {
    modified: Option<SystemTime>,
    len: u64,
    rows: Vec<Sample>,
}

fn regular(path: &Path) -> Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path).map_err(|_| READ)?;
    if !meta.is_file() || meta.len() > MAX_BYTES { return Err(INVALID.into()); }
    Ok(meta)
}

impl Block {
    fn load(path: &Path, meta: fs::Metadata) -> Result<Self> {
        let mut bytes = Vec::new();
        fs::File::open(path).and_then(|f| f.take(MAX_BYTES + 1).read_to_end(&mut bytes)).map_err(|_| READ)?;
        if bytes.len() as u64 != meta.len() { return Err(INVALID.into()); }
        // Reject positional structs as well as duplicate keys and unknown fields.
        let shape: Vec<serde_json::Value> = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        if shape.is_empty() || shape.len() > BLOCK || !shape.iter().all(|row| row["snapshot"].is_object()) {
            return Err(INVALID.into());
        }
        let rows: Vec<Sample> = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        if rows.iter().any(|s| s.timestamp > 8_640_000_000_000_000 || !s.snapshot.valid()) ||
            rows.windows(2).any(|pair| pair[0].timestamp > pair[1].timestamp) {
            return Err(INVALID.into());
        }
        Ok(Self { modified: meta.modified().ok(), len: meta.len(), rows })
    }

    fn save(dir: &Path, index: u64, rows: Vec<Sample>) -> Result<Self> {
        let path = dir.join(format!("{index}.json"));
        let bytes = serde_json::to_vec(&rows).map_err(|_| WRITE)?;
        if bytes.len() as u64 > MAX_BYTES { return Err(WRITE.into()); }
        Store(dir.to_owned()).write_atomic(&path, &bytes).map_err(|_| WRITE)?;
        let meta = regular(&path)?;
        Ok(Self { modified: meta.modified().ok(), len: meta.len(), rows })
    }
}

// v1 imports can carry non-UUID IDs. Encode *all* bytes, splitting long names
// into distinct directory components, including on case-insensitive filesystems.
fn directory(db: &Store, id: &str) -> Result<PathBuf> {
    if id.is_empty() || id.len() > 4096 { return Err("指标历史连接 ID 无效".into()); }
    let mut path = db.0.clone();
    let parts = id.as_bytes().chunks(96).map(|chunk| {
        chunk.iter().map(|b| format!("{b:02x}")).collect::<String>()
    });
    for part in std::iter::once(HISTORY.to_owned()).chain(parts).chain(std::iter::once("samples".to_owned())) {
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(m) if m.is_dir() => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            _ => return Err(READ.into()),
        }
    }
    Ok(path)
}

fn files(dir: &Path) -> Result<BTreeMap<u64, PathBuf>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(_) => return Err(READ.into()),
    };
    let mut paths = BTreeMap::new();
    for entry in entries {
        let entry = entry.map_err(|_| READ)?;
        let name = entry.file_name().into_string().map_err(|_| INVALID)?;
        let index = name.strip_suffix(".json").and_then(|s| s.parse::<u64>().ok()).ok_or(INVALID)?;
        if name != format!("{index}.json") || !entry.file_type().map_err(|_| READ)?.is_file() {
            return Err(INVALID.into());
        }
        paths.insert(index, entry.path());
    }
    Ok(paths)
}

/// A live connection caches validated blocks. Normal sampling only rewrites
/// the tail and, during retention, the oldest partial block.
#[derive(Default)]
pub struct History {
    dir: PathBuf,
    blocks: BTreeMap<u64, Block>,
}

impl History {
    fn sync(&mut self, db: &Store, id: &str, now: u64) -> Result<()> {
        let dir = directory(db, id)?;
        if dir != self.dir {
            self.blocks.clear();
            self.dir = dir;
        }
        let paths = files(&self.dir)?;
        // Allow two partial ends, including a write interrupted before pruning.
        if paths.len() > MAX_SAMPLES / BLOCK + 2 { return Err(INVALID.into()); }
        self.blocks.retain(|key, _| paths.contains_key(key));
        let mut previous = 0;
        let total = paths.len();
        let cutoff = now.saturating_sub(WEEK_MS);
        for (position, (index, path)) in paths.into_iter().enumerate() {
            let meta = regular(&path)?;
            // Only reuse untouched blocks. Size and mtime alone cannot prove
            // that a file is safe to replace. Recheck the tail and every block
            // that could be pruned, even if all later blocks were full.
            let remaining = total - position;
            let cached = remaining > 1 && remaining * BLOCK < MAX_SAMPLES &&
                self.blocks.get(&index).is_some_and(|block| {
                    block.rows[0].timestamp >= cutoff && block.len == meta.len() &&
                        block.modified.is_some() && block.modified == meta.modified().ok()
                });
            if !cached {
                self.blocks.insert(index, Block::load(&path, meta)?);
            }
            let rows = &self.blocks[&index].rows;
            if rows[0].timestamp < previous { return Err(INVALID.into()); }
            previous = rows[rows.len()-1].timestamp;
        }
        Ok(())
    }

    fn samples(&self) -> impl DoubleEndedIterator<Item=&Sample> {
        self.blocks.values().flat_map(|block| &block.rows)
    }

    pub fn append(&mut self, db: &Store, id: &str, timestamp: u64, snapshot: &Snapshot) -> Result<()> {
        if !snapshot.valid() || timestamp > 8_640_000_000_000_000 {
            return Err("指标样本无效".into());
        }
        self.sync(db, id, timestamp)?;
        if self.samples().next_back().is_some_and(|s| s.timestamp > timestamp) {
            return Err("本机时间早于最新指标历史，已暂停写入，请检查系统时钟".into());
        }
        let (index, mut rows) = match self.blocks.last_key_value() {
            None => (0, Vec::new()),
            Some((&key, tail)) if tail.rows.len() < BLOCK => (key, tail.rows.clone()),
            Some((&key, _)) => (key.checked_add(1).ok_or(INVALID)?, Vec::new()),
        };
        rows.push(Sample { timestamp, snapshot: snapshot.clone() });
        self.blocks.insert(index, Block::save(&self.dir, index, rows)?);
        let cutoff = timestamp.saturating_sub(WEEK_MS);
        let mut excess = self.blocks.values().map(|b| b.rows.len()).sum::<usize>().saturating_sub(MAX_SAMPLES);
        while let Some((&key, block)) = self.blocks.first_key_value() {
            let n = block.rows.partition_point(|s| s.timestamp < cutoff).max(excess.min(block.rows.len()));
            if n == 0 { break; }
            if n < block.rows.len() {
                let kept = block.rows[n..].to_vec();
                self.blocks.insert(key, Block::save(&self.dir, key, kept)?);
                break;
            }
            fs::remove_file(self.dir.join(format!("{key}.json"))).map_err(|_| WRITE)?;
            self.blocks.remove(&key);
            excess = excess.saturating_sub(n);
        }
        Ok(())
    }

    pub fn query(&mut self, db: &Store, id: &str, hours: u16, now: u64) -> Result<Trend> {
        if !matches!(hours, 1 | 24 | 168) { return Err("请选择最近 1 小时、24 小时或 7 天".into()); }
        self.sync(db, id, now)?;
        let start = now.saturating_sub(u64::from(hours) * HOUR_MS);
        let mut rows: Vec<_> = self.samples().rev().take(MAX_SAMPLES)
            .take_while(|s| s.timestamp >= start).filter(|s| s.timestamp <= now)
            .map(|s| (s.timestamp, s.snapshot.values())).collect();
        rows.reverse();
        let series = (!rows.is_empty()).then(|| std::array::from_fn(|i| Series::from_samples(&rows, i)));
        Ok(Trend { start, end: now, count: rows.len(), series })
    }
}

impl Store {
    // Only an explicit confirmation can remove malformed history. Never recurse
    // through symlinks or delete arbitrary files from a user-selected path.
    pub fn clear_history(&self, id: &str) -> Result<()> {
        self.get(id)?;
        let dir = directory(self, id)?;
        for path in files(&dir)?.values() {
            fs::remove_file(path).map_err(|_| CLEAR)?;
        }
        Ok(())
    }

    pub(in crate::store) fn delete_with_history(&self, id: &str, commit: impl FnOnce() -> Result<()>) -> Result<()> {
        let mut history = History::default();
        history.sync(self, id, 0)?;
        if history.blocks.is_empty() { return commit(); }
        // Move the validated directory aside first. If the profile write fails
        // restore it, retaining the staged files even if rollback itself fails.
        let dir = history.dir;
        let staged = dir.with_file_name(format!("removing-{}", uuid::Uuid::new_v4()));
        fs::rename(&dir, &staged).map_err(|_| CLEAR)?;
        if let Err(e) = commit() {
            fs::rename(&staged, &dir).map_err(|_| "删除失败，指标历史已保留在原目录旁，请手动恢复")?;
            return Err(e);
        }
        fs::remove_dir_all(staged).map_err(|_| "连接已删除，清理暂存的指标历史失败".into())
    }
}

#[derive(Debug, Serialize)]
pub struct Trend {
    pub start: u64,
    pub end: u64,
    pub count: usize,
    pub series: Option<[Series; 3]>,
}

#[derive(Debug, Serialize)]
pub struct Series {
    pub peak: f64,
    pub mean: f64,
    pub latest: f64,
    pub points: Vec<(u64, f64)>,
}

impl Series {
    fn from_samples(rows: &[(u64, [f64; 3])], i: usize) -> Self {
        let mut points = Vec::new();
        let mut sum = 0.0;
        let mut peak = 0.0_f64;
        // Full-resolution statistics. Bound IPC and SVG size but preserve
        // extrema, their chronological order, and the first and last readings.
        for group in rows.chunks(rows.len().div_ceil(200)) {
            let mut low = 0;
            let mut high = 0;
            for (j, (_, values)) in group.iter().enumerate() {
                sum += values[i];
                if values[i] < group[low].1[i] { low = j; }
                if values[i] > group[high].1[i] { high = j; }
            }
            peak = peak.max(group[high].1[i]);
            for j in [0, low.min(high), low.max(high), group.len()-1] {
                let point = (group[j].0, group[j].1[i]);
                if points.last() != Some(&point) { points.push(point); }
            }
        }
        Self { peak, mean: sum / rows.len() as f64, latest: rows[rows.len()-1].1[i], points }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_week_rotates_blocks_and_preserves_peaks_and_exact_statistics() {
        let root = tempfile::tempdir().unwrap();
        let db = Store(root.path().into());
        let dir = directory(&db, "fake").unwrap();
        let mut history = History::default();
        let snapshot = Snapshot { cpu: 10.0, memory_used: 1, memory_total: 2, disk_used: 2,
            disk_total: 10, load: [0.0; 3], uptime: 0 };
        // Seed through the same disk encoder without 100,800 separate fsyncs.
        for index in 0..MAX_SAMPLES / BLOCK {
            let rows = (0..BLOCK).map(|j| {
                let i = index * BLOCK + j;
                let mut snapshot = snapshot.clone();
                if i == 0 { snapshot.cpu = 100.0; }
                if i == 17_099 { snapshot.cpu = 99.0; }
                Sample { timestamp: i as u64 * 5_000, snapshot }
            }).collect();
            Block::save(&dir, index as u64, rows).unwrap();
        }
        let now = MAX_SAMPLES as u64 * 5_000;
        history.append(&db, "fake", now, &snapshot).unwrap();
        let mut reopened = History::default();
        let trend = reopened.query(&db, "fake", 168, now).unwrap();
        assert_eq!(reopened.samples().count(), MAX_SAMPLES);
        assert_eq!(reopened.samples().next().unwrap().timestamp, 5_000);
        assert_eq!(trend.count, MAX_SAMPLES);
        let [cpu, memory, disk] = trend.series.unwrap();
        assert_eq!((cpu.peak, cpu.latest), (99.0, 10.0));
        assert_eq!(cpu.mean, 10.0 + 89.0 / MAX_SAMPLES as f64);
        assert!(cpu.points.contains(&(17_099 * 5_000, 99.0)));
        assert!(cpu.points.len() <= 800);
        assert_eq!((memory.mean, disk.mean), (50.0, 20.0));
        reopened.append(&db, "fake", now + WEEK_MS + 1, &snapshot).unwrap();
        assert_eq!(files(&dir).unwrap().len(), 1);
        assert_eq!(reopened.samples().count(), 1);
    }

    #[test]
    fn rollback_keeps_history_when_profile_commit_fails() {
        let root = tempfile::tempdir().unwrap();
        let db = Store(root.path().into());
        let mut history = History::default();
        let snapshot = Snapshot { cpu: 10.0, memory_used: 1, memory_total: 2, disk_used: 2,
            disk_total: 10, load: [0.0; 3], uptime: 0 };
        history.append(&db, "fake", 100, &snapshot).unwrap();
        assert!(db.delete_with_history("fake", || Err("模拟写入失败".into())).is_err());
        assert_eq!(History::default().query(&db, "fake", 1, 100).unwrap().count, 1);
    }
}

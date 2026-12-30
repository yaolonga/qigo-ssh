use super::Store;
use ops_core::Result;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const INVALID: &str = "snippets.json 格式或内容错误，已保留原文件";
const MISSING: &str = "片段不存在";
const MAX_JS_DATE_MS: u64 = 8_640_000_000_000_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SnippetDraft {
    pub id: String,
    pub name: String,
    pub command: String,
    pub description: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snippet {
    pub id: String,
    pub name: String,
    pub command: String,
    pub description: String,
    pub updated_at: u64,
}

impl Snippet {
    fn validate(&self) -> Result<()> {
        if self.name.trim().is_empty() || self.command.trim().is_empty() {
            return Err("片段名称和命令不能为空".into());
        }
        if self.name.len() > 128 || self.command.len() > 4096 || self.description.len() > 1024 {
            return Err("名称、命令、说明分别限 128、4096、1024 个 UTF-8 字节".into());
        }
        // Keep the original bytes. Never strip or join lines of shell input.
        for field in [&self.name, &self.command, &self.description] {
            if field.chars().any(|c| {
                c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{061c}' |
                    '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            }) {
                return Err("片段不能包含换行、控制字符或双向文本控制符".into());
            }
        }
        if !(1..=MAX_JS_DATE_MS).contains(&self.updated_at) {
            return Err("片段更新时间无效".into());
        }
        Ok(())
    }
}

impl Store {
    pub(super) fn snippets_file(&self) -> PathBuf {
        self.0.join("snippets.json")
    }

    pub fn list_snippets(&self) -> Result<Vec<Snippet>> {
        let rows: Vec<Snippet> = self.read_collection(&self.snippets_file())?;
        let mut ids = HashSet::new();
        for row in &rows {
            let id = Uuid::parse_str(&row.id).map_err(|_| INVALID)?;
            if id.is_nil() || id.to_string() != row.id || !ids.insert(id) {
                return Err(INVALID.into());
            }
            row.validate().map_err(|_| INVALID)?;
        }
        Ok(rows)
    }

    pub fn save_snippet(&self, draft: SnippetDraft) -> Result<Snippet> {
        let create = draft.id.is_empty();
        let row = Snippet {
            id: if create { Uuid::new_v4().to_string() } else { draft.id },
            name: draft.name,
            command: draft.command,
            description: draft.description,
            updated_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| "系统时间无效")?
                .as_millis() as u64,
        };
        row.validate()?;
        let mut rows = self.list_snippets()?;
        if create {
            rows.push(row.clone());
        } else {
            let old = rows.iter_mut().find(|s| s.id == row.id).ok_or(MISSING)?;
            *old = row.clone();
        }
        self.write_collection(&self.snippets_file(), &rows)?;
        Ok(row)
    }

    pub fn delete_snippet(&self, id: &str) -> Result<()> {
        let mut rows = self.list_snippets()?;
        let index = rows.iter().position(|s| s.id == id).ok_or(MISSING)?;
        rows.remove(index);
        self.write_collection(&self.snippets_file(), &rows)
    }
}

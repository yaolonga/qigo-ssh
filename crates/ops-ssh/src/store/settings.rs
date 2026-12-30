//! Local display preferences. Never forward unknown JSON fields to the UI or disk.
use super::Store;
use ops_core::Result;
use serde::{Deserialize, Serialize};
use std::{fs, io::{ErrorKind, Read}, path::Path};

pub(super) const FILE: &str = "settings.json";
const MAX_BYTES: u64 = 16 * 1024;
const INVALID: &str = "应用设置文件 settings.json 损坏或内容无效，已保留原文件。请修复或恢复默认设置。";
const UNREADABLE: &str = "无法读取 settings.json，请检查文件类型和权限。";

// Unit enums also accept {"light":null} in serde_json. Require actual strings.
fn identifier<'de, D, T>(input: D) -> std::result::Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(serde::de::value::StringDeserializer::new(String::deserialize(input)?))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FontFamily { Default, Menlo, DejaVu }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Theme { Dark, Light }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CursorStyle { Block, Underline, Bar }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppSettings {
    pub font_size: u32,
    #[serde(deserialize_with = "identifier")]
    pub font_family: FontFamily,
    #[serde(deserialize_with = "identifier")]
    pub theme: Theme,
    pub scrollback: u32,
    #[serde(deserialize_with = "identifier")]
    pub cursor_style: CursorStyle,
    pub cursor_blink: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            font_size: 14, font_family: FontFamily::Default, theme: Theme::Dark,
            scrollback: 5000, cursor_style: CursorStyle::Block, cursor_blink: true,
        }
    }
}

impl AppSettings {
    pub fn validate(&self) -> Result<()> {
        if !(10..=24).contains(&self.font_size) {
            return Err("终端字号必须是 10 到 24 的整数。".into());
        }
        if !(1000..=50_000).contains(&self.scrollback) {
            return Err("滚动回溯行数必须是 1000 到 50000 的整数。".into());
        }
        Ok(())
    }

    // Only older files can omit fields. A partial IPC message must not reset preferences.
    pub fn from_input(value: serde_json::Value) -> Result<Self> {
        let fields = ["fontSize", "fontFamily", "theme", "scrollback", "cursorStyle", "cursorBlink"];
        if !value.is_object() || fields.iter().any(|key| value.get(*key).is_none()) {
            return Err("应用设置不完整，请重新打开面板。".into());
        }
        let settings: Self = serde_json::from_value(value)
            .map_err(|_| "应用设置格式无效，请检查字号、字体、主题、回溯行数和光标选项。")?;
        settings.validate()?;
        Ok(settings)
    }
}

fn regular_file(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Ok(meta) if meta.is_file() => Ok(true),
        _ => Err(UNREADABLE.into()),
    }
}

impl Store {
    pub fn settings(&self) -> Result<AppSettings> {
        let path = self.0.join(FILE);
        if !regular_file(&path)? { return Ok(AppSettings::default()); }
        let mut bytes = Vec::new();
        fs::File::open(path).and_then(|f| f.take(MAX_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|_| UNREADABLE)?;
        // A struct also accepts positional arrays in serde. Only objects are settings.
        if bytes.len() as u64 > MAX_BYTES || !bytes.trim_ascii_start().starts_with(b"{") {
            return Err(INVALID.into());
        }
        let settings: AppSettings = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        settings.validate().map_err(|e| format!("{INVALID} {e}"))?;
        Ok(settings)
    }

    pub fn save_settings(&self, settings: AppSettings) -> Result<()> {
        settings.validate()?;
        self.settings()?;
        self.write_settings(settings)
    }

    pub fn reset_settings(&self) -> Result<AppSettings> {
        regular_file(&self.0.join(FILE))?;
        let settings = AppSettings::default();
        self.write_settings(settings)?;
        Ok(settings)
    }

    fn write_settings(&self, settings: AppSettings) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(&settings).map_err(|_| "应用设置编码失败")?;
        self.write_atomic(&self.0.join(FILE), &bytes).map_err(|_| "保存应用设置失败，请检查数据目录和写入权限。".into())
    }
}

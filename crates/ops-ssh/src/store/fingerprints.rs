use super::{route, valid_pin, Profile, Store};
use crate::audit::{Action, Target};
use ops_core::Result;
use serde::Deserialize;

/// Bind the confirmation to the displayed host and old pin. No authentication
/// settings or private key paths are needed in a fingerprint request.
#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FingerprintTarget {
    pub id: String,
    name: String,
    host: String,
    port: u16,
    username: String,
    jump_profile_id: Option<String>,
    fingerprint: Option<String>,
}

impl From<&Profile> for FingerprintTarget {
    fn from(p: &Profile) -> Self {
        Self {
            id: p.id.clone(), name: p.name.clone(), host: p.host.clone(), port: p.port,
            username: p.username.clone(), jump_profile_id: p.jump_profile_id.clone(),
            fingerprint: p.fingerprint.clone(),
        }
    }
}

// Only manual input permits one padding character. The existing verifier
// checks the exact digest length, standard alphabet and zero trailing bits.
fn normalize(input: &str) -> Result<&str> {
    let pin = input.strip_suffix('=').unwrap_or(input);
    if !valid_pin(pin) {
        return Err("指纹格式错误，请输入 SHA256: 加 32 字节摘要的标准 Base64（43 个字符，末尾可加一个 =）".into());
    }
    Ok(pin)
}

impl Store {
    pub fn reset_fingerprint(&self, expected: &FingerprintTarget) -> Result<Vec<Profile>> {
        self.change_fingerprint(expected, None)
    }

    pub fn import_fingerprint(&self, expected: &FingerprintTarget, input: &str) -> Result<Vec<Profile>> {
        self.change_fingerprint(expected, Some(normalize(input)?))
    }

    fn change_fingerprint(&self, expected: &FingerprintTarget, new: Option<&str>) -> Result<Vec<Profile>> {
        let mut rows = self.list()?;
        // Reads still allow a bad pin so existing per-hop diagnostics work.
        // A manual change must never rewrite a damaged store.
        if rows.iter().filter_map(|p| p.fingerprint.as_deref()).any(|pin| !valid_pin(pin)) {
            return Err("servers.json 中有无效指纹，已保留原文件，请先备份并修复".into());
        }
        let current = rows.iter_mut().find(|p| p.id == expected.id).ok_or("连接不存在")?;
        let target = Target::from(&*current);
        let action = if new.is_some() { Action::ImportFingerprint } else { Action::ResetFingerprint };
        if FingerprintTarget::from(&*current) != *expected {
            self.audit().record(&target, action, false);
            return Err("连接或指纹已变更，请刷新列表后重新核对".into());
        }
        match (current.fingerprint.as_deref(), new) {
            (Some(old), Some(pin)) if old == pin => return Ok(rows),
            (Some(_), Some(_)) => {
                self.audit().record(&target, action, false);
                return Err("已固定其他指纹，请先核实密钥轮换并重置".into());
            }
            (None, None) => return Err("该连接尚未固定指纹".into()),
            _ => {}
        }
        current.fingerprint = new.map(str::to_owned);
        route::revoke(&mut rows, &expected.id);
        let result = self.write(&rows);
        self.audit().record(&target, action, result.is_ok());
        result.map(|()| rows)
    }
}

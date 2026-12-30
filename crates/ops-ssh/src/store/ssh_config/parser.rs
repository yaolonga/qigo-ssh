use super::{Auth, Profile};
use super::super::COLLECTION_LIMIT;
use ops_core::{valid_text, validate_host_port, Result};
use std::{collections::HashSet, fs, io::Read, path::Path};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct Parsed {
    pub total: usize,
    pub warnings: Vec<String>,
    pub hosts: Vec<Host>,
}

pub(super) struct Host {
    pub line: usize,
    pub profile: Profile,
    pub aliases: Vec<String>,
    pub jump: Option<String>,
    pub warnings: Vec<String>,
    pub invalid: bool,
    seen: HashSet<String>,
}

fn warning(line: usize, message: &str) -> String {
    format!("第 {line} 行：{message}")
}

// Split only the first optional '='. Inside a quoted path both '=' and '#' are data.
fn words(rest: &str) -> Result<Vec<String>> {
    let rest = rest.trim_start();
    let mut chars = rest.strip_prefix('=').unwrap_or(rest).chars().peekable();
    let mut result = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    let mut started = false;
    while let Some(c) = chars.next() {
        if quote.is_none() {
            if c == '#' { break; }
            if c.is_whitespace() {
                if started { result.push(std::mem::take(&mut word)); }
                started = false;
                continue;
            }
        }
        started = true;
        if c == '\\' && chars.peek().is_some_and(|n| matches!(n, '"' | '\'' | '\\' | '#' | ' ')) {
            word.push(chars.next().unwrap());
        } else if quote == Some(c) {
            quote = None;
        } else if quote.is_none() && matches!(c, '"' | '\'') {
            quote = Some(c);
        } else {
            word.push(c);
        }
    }
    if quote.is_some() { return Err("引号未闭合".into()); }
    if started { result.push(word); }
    if result.is_empty() || result.iter().any(String::is_empty) { return Err("缺少参数".into()); }
    Ok(result)
}

fn key_path(value: &str, home: Option<&Path>) -> Option<String> {
    // String expansion only. Do not stat, canonicalize or open the key.
    if value.contains('%') || value.contains("${") { return None; }
    let path = if let Some(relative) = value.strip_prefix("~/") {
        if relative.is_empty() || Path::new(relative).has_root() { return None; }
        home?.join(relative)
    } else {
        Path::new(value).to_owned()
    };
    let text = path.to_str()?;
    (path.is_absolute() && valid_text(text, 4096)).then(|| text.to_owned())
}

pub(super) fn port(value: &str) -> Option<u16> {
    if !value.bytes().all(|c| c.is_ascii_digit()) { return None; }
    value.parse().ok().filter(|&n| n != 0)
}

impl Host {
    fn new(line: usize, names: Vec<String>, warnings: &mut Vec<String>) -> Option<Self> {
        // Negation can exclude a literal in the same list. Avoid guessing which
        // aliases a conditional block would have matched.
        if names.iter().any(|s| s.starts_with('!')) {
            warnings.push(warning(line, "Host 含否定模式，已跳过此块"));
            return None;
        }
        let mut aliases = Vec::new();
        for name in names {
            if name.contains(['*', '?']) {
                warnings.push(warning(line, "已跳过 Host 通配模式"));
            } else if !valid_text(&name, 128) || name.contains(['/', '\\', '@', '=', '\u{2028}', '\u{2029}']) {
                warnings.push(warning(line, "Host 别名无效，已跳过该别名"));
            } else {
                aliases.push(name);
            }
        }
        let name = aliases.first()?.clone();
        let profile = Profile {
            id: Uuid::new_v4().to_string(), name: name.clone(), host: name, port: 22,
            username: String::new(), auth: Auth::Password, key_path: None,
            group: String::new(), tags: vec![], mcp: false, fingerprint: None, jump_profile_id: None,
            favorite: false, last_used_at: None,
        };
        Some(Self {
            line, profile, aliases, jump: None, warnings: Vec::new(), invalid: false, seen: HashSet::new(),
        })
    }

    fn field(&mut self, line: usize, key: String, args: Result<Vec<String>>, home: Option<&Path>) {
        let value = match args {
            Ok(mut values) if values.len() == 1 => values.pop().unwrap(),
            other => {
                let reason = other.err().unwrap_or_else(|| "参数过多".into());
                self.warnings.push(warning(line, &format!("{key} {reason}，已跳过此行")));
                // A broken destination, port or proxy must not turn into a
                // different endpoint or direct route by applying defaults.
                self.invalid |= matches!(key.as_str(), "hostname" | "port" | "proxyjump" | "identityfile");
                return;
            }
        };
        if !self.seen.insert(key.clone()) {
            self.warnings.push(warning(line, &format!("{key} 重复，仅采用第一项")));
            return;
        }
        let p = &mut self.profile;
        match key.as_str() {
            "hostname" => {
                if validate_host_port(&value, 22).is_err() {
                    self.invalid = true;
                    self.warnings.push(warning(line, "HostName 地址无效"));
                } else { p.host = value; }
            }
            "user" => {
                if !valid_text(&value, 128) || value.contains(char::is_whitespace) {
                    self.warnings.push(warning(line, "User 用户名无效，已跳过此行"));
                } else { p.username = value; }
            }
            "port" => match port(&value) {
                Some(n) => p.port = n,
                None => {
                    self.invalid = true;
                    self.warnings.push(warning(line, "端口无效，Port 须为 1–65535 的整数"));
                }
            },
            "identityfile" if !value.eq_ignore_ascii_case("none") => {
                if let Some(path) = key_path(&value, home) {
                    p.auth = Auth::Key;
                    p.key_path = Some(path);
                } else {
                    self.invalid = true;
                    self.warnings.push(warning(line, "IdentityFile 仅支持绝对路径或 ~/ 开头的路径，不展开变量"));
                }
            }
            "proxyjump" if !value.eq_ignore_ascii_case("none") => self.jump = Some(value),
            _ => {}
        }
    }

    fn finish(mut self, parsed: &mut Parsed) {
        if self.profile.username.is_empty() {
            self.warnings.push("用户名留空，使用前请编辑补填".into());
        }
        if let Err(reason) = self.profile.validate() {
            self.invalid = true;
            self.warnings.push(warning(self.line, &reason));
        }
        self.seen = HashSet::new();
        parsed.hosts.push(self);
    }
}

pub(super) fn read(path: &Path, home: Option<&Path>) -> Result<Parsed> {
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) {
        return Err("请选择普通的 OpenSSH 配置文件".into());
    }
    let mut bytes = Zeroizing::new(Vec::new());
    fs::File::open(path).and_then(|file| file.take(COLLECTION_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)).map_err(|_| "无法读取 OpenSSH 配置文件")?;
    if bytes.len() > COLLECTION_LIMIT { return Err("OpenSSH 配置超过 2 MiB 限制".into()); }
    let text = std::str::from_utf8(&bytes).map_err(|_| "请选择 UTF-8 编码的 OpenSSH 配置文件")?;
    parse(text.trim_start_matches('\u{feff}'), home)
}

fn parse(text: &str, home: Option<&Path>) -> Result<Parsed> {
    let mut parsed = Parsed::default();
    let mut current: Option<Host> = None;
    let mut inside_block = false;
    let mut directives = 0;
    for (i, raw) in text.lines().enumerate() {
        let line = i + 1;
        let raw = raw.trim_start();
        if raw.is_empty() || raw.starts_with('#') { continue; }
        directives += 1;
        if directives > 20_000 { return Err("OpenSSH 配置超过 20,000 条指令，请分批导入".into()); }
        let end = raw.find(|c: char| c.is_whitespace() || c == '=' || c == '#').unwrap_or(raw.len());
        let key = raw[..end].to_ascii_lowercase();
        let rest = &raw[end..];
        match key.as_str() {
            "include" => parsed.warnings.push(warning(line, "已跳过 Include，未读取引用文件")),
            "host" | "match" => {
                if let Some(host) = current.take() { host.finish(&mut parsed); }
                inside_block = true;
                if key == "match" {
                    parsed.warnings.push(warning(line, "已跳过 Match 条件块"));
                    continue;
                }
                parsed.total += 1;
                current = match words(rest) {
                    Ok(names) => Host::new(line, names, &mut parsed.warnings),
                    Err(e) => {
                        parsed.warnings.push(warning(line, &format!("Host {e}，已跳过此块")));
                        None
                    }
                };
            }
            _ if inside_block && current.is_none() => continue,
            _ if !inside_block => parsed.warnings.push(warning(line, "已跳过 Host 块外的指令")),
            _ => {
                let host = current.as_mut().unwrap();
                match key.as_str() {
                    "hostname" | "user" | "port" | "identityfile" | "proxyjump" =>
                        host.field(line, key, words(rest), home),
                    "proxycommand" => {
                        if words(rest).is_ok_and(|args| args.len() == 1 && args[0].eq_ignore_ascii_case("none")) {
                            continue;
                        }
                        host.invalid = true;
                        host.warnings.push(warning(line, "不支持 ProxyCommand，未执行命令"));
                    }
                    // Never copy unknown keys, values or original text to the preview or log.
                    _ => host.warnings.push(warning(line, "无法识别或不支持的指令，已忽略此行")),
                }
            }
        }
    }
    if let Some(host) = current { host.finish(&mut parsed); }
    Ok(parsed)
}

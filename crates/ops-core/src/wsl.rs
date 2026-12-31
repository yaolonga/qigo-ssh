//! Pure parsers for local WSL output. Process management belongs to the caller.
use crate::Result;
use std::collections::HashSet;

#[derive(Debug, PartialEq, Eq)]
pub struct Distro {
    pub name: String,
    pub state: String,
    pub version: u8,
    pub is_default: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Container {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub ports: String,
}

// No table header or alignment. A final tab represents an empty Ports field.
pub const PS_FORMAT: &str = "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}";

pub fn valid_distro(name: &str) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || matches!(c, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}');
    name.chars().next().is_some_and(word)
        && name.chars().count() <= 128
        && !name.ends_with(' ')
        && !name.contains("  ")
        && name.chars().all(|c| word(c) || matches!(c, '.' | '-' | '_' | ' '))
}

pub fn valid_container_id(id: &str) -> bool {
    // docker ps --no-trunc returns the entire ID. Never accept a name or ambiguous prefix.
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn field(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && value.trim() == value
        && !value.chars().any(|c| c.is_control() || matches!(c,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

const MAX_DISTRO_LIST_BYTES: usize = 512 * 1024;
// Room for 128 three-byte Han characters, 128 state bytes and column padding.
const MAX_DISTRO_LINE_BYTES: usize = 1024;

/// Parse raw distribution list output, never Docker output. A BOM-less
/// UTF-16LE table contains NUL bytes in its ASCII separators and versions.
pub fn parse_distros_bytes(bytes: &[u8]) -> Result<Vec<Distro>> {
    const ERROR: &str = "无法解码 WSL 发行版列表";
    if bytes.len() > MAX_DISTRO_LIST_BYTES || bytes.starts_with(b"\xfe\xff") {
        return Err(ERROR.into());
    }
    let utf16le = bytes.starts_with(b"\xff\xfe")
        || (!bytes.starts_with(b"\xef\xbb\xbf") && bytes.contains(&0));
    if !utf16le {
        return parse_distros(std::str::from_utf8(bytes).map_err(|_| ERROR)?);
    }

    let pairs = bytes.chunks_exact(2);
    if !pairs.remainder().is_empty() {
        return Err(ERROR.into());
    }
    let units = pairs.map(|pair| u16::from_le_bytes([pair[0], pair[1]]));
    let text = char::decode_utf16(units)
        .collect::<std::result::Result<String, _>>()
        .map_err(|_| ERROR)?;
    // Only final UTF-16 terminators are padding. Never splice a name or state.
    parse_distros(text.trim_end_matches('\0'))
}

fn invalid_distro_char(c: char) -> bool {
    match c {
        ' ' | '\t' => false,
        '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}' => true,
        _ => c.is_control() || c.is_whitespace(),
    }
}

fn distro_header(line: &str) -> bool {
    line.split_ascii_whitespace().eq(["NAME", "STATE", "VERSION"])
        || line.split_ascii_whitespace().eq(["名称", "状态", "版本"])
        || line.split_ascii_whitespace().eq(["名稱", "狀態", "版本"])
}

fn name_and_state(columns: &str) -> Option<(&str, &str)> {
    // A tab or padding separates columns that may themselves contain single spaces.
    // Trimming first would hide the empty state in "Dev Box\t\t2".
    let boundary = columns.find("  ").into_iter().chain(columns.find('\t')).min();
    if let Some(i) = boundary {
        let (name, state) = columns.split_at(i);
        return Some((name.trim_end(), state.trim()));
    }
    // With no padding, "Beta Not Running" could select "Beta Not" and trigger
    // an automatic Docker query. Only two single words are unambiguous.
    let (name, state) = columns.split_once(' ')?;
    (!state.contains(' ')).then_some((name, state))
}

/// Parse decoded `wsl.exe --list --verbose` output. Keep the original state
/// for the caller's full-field comparison, including unknown localizations.
pub fn parse_distros(text: &str) -> Result<Vec<Distro>> {
    const ERROR: &str = "无法解析 WSL 发行版列表，请检查 WSL 版本及发行版名称";
    if text.len() > MAX_DISTRO_LIST_BYTES {
        return Err(ERROR.into());
    }
    let mut rows = Vec::new();
    let mut names = HashSet::new();
    let mut default_seen = false;
    let mut first = true;
    for line in text.strip_prefix('\u{feff}').unwrap_or(text).lines() {
        // Check even blank lines and headers before trimming can hide controls.
        if line.len() > MAX_DISTRO_LINE_BYTES || line.chars().any(invalid_distro_char) {
            return Err(ERROR.into());
        }
        let line = line.trim();
        if line.is_empty() { continue; }
        if first {
            first = false;
            if distro_header(line) { continue; }
        }
        let is_default = line.starts_with('*');
        let line = line.strip_prefix('*').unwrap_or(line).trim_start();
        let (columns, version) = line.rsplit_once([' ', '\t']).ok_or(ERROR)?;
        let version = match version {
            "1" => 1,
            "2" => 2,
            _ => return Err(ERROR.into()),
        };
        let (name, state) = name_and_state(columns).ok_or(ERROR)?;
        // Another padded boundary could be part of the name. Don't silently
        // shorten the target and run Docker in a different distribution.
        if !valid_distro(name) || !field(state, 128) || state.contains("  ")
            || !names.insert(name.to_ascii_lowercase())
            || (default_seen && is_default) || rows.len() >= 256
        {
            return Err(ERROR.into());
        }
        default_seen |= is_default;
        rows.push(Distro { name: name.into(), state: state.into(), version, is_default });
    }
    Ok(rows)
}

pub fn parse_containers(text: &str) -> Result<Vec<Container>> {
    const ERROR: &str = "无法解析 Docker 容器列表，请检查发行版中的 Docker CLI 版本";
    let mut rows = Vec::new();
    let mut ids = HashSet::new();
    for line in text.lines().filter(|s| !s.is_empty()) {
        let mut fields = line.split('\t');
        let mut next = || fields.next().ok_or(ERROR);
        let (id, name, image, state, status, ports) = (next()?, next()?, next()?, next()?, next()?, next()?);
        if fields.next().is_some() || !valid_container_id(id) || !ids.insert(id)
            || !field(name, 255) || !field(image, 512) || !field(state, 32)
            || !field(status, 256) || (!ports.is_empty() && !field(ports, 2048))
            || rows.len() >= 2048
        {
            return Err(ERROR.into());
        }
        rows.push(Container {
            id: id.into(), name: name.into(), image: image.into(), state: state.into(),
            status: status.into(), ports: ports.into(),
        });
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verbose_list_handles_bom_crlf_blanks_and_stars() {
        let rows = parse_distros("\u{feff}  NAME            STATE      VERSION\r\n\r\n\
            * Ubuntu-24.04    Running      2  \r\n  Debian    Stopped     1\r\n").unwrap();
        assert_eq!(rows, [
            Distro { name: "Ubuntu-24.04".into(), state: "Running".into(), version: 2, is_default: true },
            Distro { name: "Debian".into(), state: "Stopped".into(), version: 1, is_default: false },
        ]);
    }

    #[test]
    fn localized_and_unpadded_columns_preserve_text() {
        let rows = parse_distros("\n 名称   状态     版本\n  研发 环境_1   正在运行   2\n*测试机\t已停止\t1").unwrap();
        assert_eq!(rows[0].name, "研发 环境_1");
        assert_eq!(rows[0].state, "正在运行");
        assert!(rows[1].is_default);
        assert_eq!(rows[1].name, "测试机");
        assert_eq!(parse_distros("My Linux   Not Running   2").unwrap()[0].state, "Not Running");
        assert_eq!(parse_distros("名称测试 Running 2").unwrap()[0].name, "名称测试");
        assert!(!parse_distros("Debian Stopped 1").unwrap()[0].is_default);
    }

    #[test]
    fn empty_lists_and_header_without_rows() {
        for input in ["", " \r\n", "NAME STATE VERSION\n", "名稱\t狀態\t版本"] {
            assert!(parse_distros(input).unwrap().is_empty());
        }
        assert!(parse_containers("\r\n\n").unwrap().is_empty());
    }

    #[test]
    fn invalid_or_ambiguous_distro_rows_fail_together() {
        for bad in ["bad", "Linux  2", "Linux Running 0", "Linux Running 2.0",
            "Linux Run\0ning 2", "Linux Run\u{202e}ning 2", "Linux;id Running 2",
            "* other Stopped 1", "ubuntu Running 2", "NAME STATE VERSION",
            "Debian  Test    Running    2", "Debian\tTest\tStopped\t1"]
        {
            let err = parse_distros(&format!("* Ubuntu Running 2\n{bad}")).unwrap_err();
            assert!(!err.contains(bad));
        }
        let many = (0..257).map(|n| format!("Linux{n} Running 2\n")).collect::<String>();
        assert!(parse_distros(&many).is_err());
    }

    #[test]
    fn only_supported_distro_names_can_be_arguments() {
        for name in ["Ubuntu-22.04", "openSUSE_Tumbleweed", "Arch Linux", "中文测试", &"测".repeat(128)] {
            assert!(valid_distro(name), "{name}");
        }
        for name in ["", " x", "x ", "a  b", "x\tb", "x\n", "x\0", "..", "-d", "--help", "a/b",
            "a\\b", "a:b", "a\"b", "a'b", "a&b", "a|b", "a;b", "$(x)", "%PATH%", "a\u{202e}b", &"测".repeat(129)]
        {
            assert!(!valid_distro(name), "{name}");
        }
    }

    #[test]
    fn exact_full_hex_id_only() {
        assert!(valid_container_id(&"09abcf12".repeat(8)));
        for id in ["", "container", "--help", "0123456789ab", &"a".repeat(63), &"a".repeat(65),
            &"F".repeat(64), &"g".repeat(64), &format!("{};", "a".repeat(63)), &format!("{}\n", "a".repeat(63))]
        {
            assert!(!valid_container_id(id));
        }
    }

    #[test]
    fn formatted_ps_preserves_status_ports_and_empty_last_field() {
        let ports = "127.0.0.1:8080->80/tcp, [::1]:443->443/tcp";
        let input = format!("{}\tapi\tdemo.invalid/app:2\trunning\tUp 1 hour (healthy)\t{ports}\r\n\
            {}\t旧任务\tdemo.invalid/job:1\texited\tExited (1) 2 days ago\t\n", "a".repeat(64), "b".repeat(64));
        let rows = parse_containers(&input).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].image, "demo.invalid/app:2");
        assert_eq!(rows[0].status, "Up 1 hour (healthy)");
        assert_eq!(rows[0].ports, ports);
        assert_eq!(rows[1].name, "旧任务");
        assert_eq!(rows[1].state, "exited");
        assert_eq!(rows[1].ports, "");
    }

    #[test]
    fn malformed_ps_never_returns_partial_or_untrusted_diagnostics() {
        let good = format!("{}\tapp\tdemo:1\trunning\tUp 1 day\t", "0".repeat(64));
        let other = good.replace(&"0".repeat(64), &"1".repeat(64));
        for bad in [good.clone(), other.trim_end().into(), format!("{other}port\textra"),
            other.replace("app", ""), other.replace("app", "a\u{1b}b"), other.replace("demo", "x\u{2066}"),
            other.replace("Up 1 day", ""), format!("{other}{}", "p".repeat(2049)), "diagnostic".into()]
        {
            let err = parse_containers(&format!("{good}\n{bad}")).unwrap_err();
            assert!(!err.contains(&bad));
        }
    }

    #[test]
    fn ps_bounds_are_utf8_byte_limits() {
        let fields = ["0".repeat(64), "a".repeat(255), "镜".repeat(170) + "12",
            "s".repeat(32), "u".repeat(256), "p".repeat(2048)];
        assert_eq!(parse_containers(&fields.join("\t")).unwrap().len(), 1);
        for i in 1..fields.len() {
            let mut row = fields.clone();
            row[i].push('x');
            assert!(parse_containers(&row.join("\t")).is_err());
        }
    }

    #[test]
    fn ps_row_limit_is_inclusive() {
        let mut text = (0..2048).map(|i| format!("{i:064x}\tapp\tdemo:1\tcreated\tCreated\t\n")).collect::<String>();
        assert_eq!(parse_containers(&text).unwrap().len(), 2048);
        text.push_str(&format!("{}\tapp\tdemo:1\tcreated\tCreated\t\n", "f".repeat(64)));
        assert!(parse_containers(&text).is_err());
    }
}

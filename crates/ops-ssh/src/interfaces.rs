//! Read an iproute2 address dump on the existing desktop command connection.
use crate::{contains_text_controls, Remote, Result};
use serde::{de, Deserialize, Serialize};
use std::{collections::HashSet, marker::PhantomData, net::IpAddr, num::NonZeroU32};

const COLLECT: &str = "env LC_ALL=C ip -j address show";
const MAX_OUTPUT: u64 = 512 * 1024;
const MAX_INTERFACES: usize = 1024;
const MAX_ADDRESSES: usize = 128;
// Linux IFNAMSIZ, ALTIFNAMSIZ and IFALIASZ include the trailing NUL.
const MAX_NAME_BYTES: usize = 15;
const MAX_ALT_NAME_BYTES: usize = 127;
const MAX_IFALIAS_BYTES: usize = 255;
const MAX_METADATA_BYTES: usize = 256;
const INVALID: &str = "网络接口数据格式异常或字段超限，请检查远端 iproute2 的 JSON 支持";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInterface {
    name: String,
    up: bool,
    oper_state: String,
    mac: Option<String>,
    ipv4: Vec<String>,
    ipv6: Vec<String>,
}

impl Remote {
    pub fn list_interfaces(&self) -> Result<Vec<NetworkInterface>> {
        let (output, code) = self.run_with_reader(COLLECT, |channel| read_output(channel))?;
        NetworkInterface::parse_output(&output, code)
    }
}

impl NetworkInterface {
    /// Parse a complete local copy of `ip -j address show` and its exit status.
    /// No command is run. Only a successful empty JSON array means no interfaces.
    pub fn parse_output(output: &str, code: i32) -> Result<Vec<Self>> {
        parse(output, code)
    }
}

fn read_output(reader: impl std::io::Read) -> Result<String> {
    String::from_utf8(ops_core::limited_bytes(reader, MAX_OUTPUT)?).map_err(|_| INVALID.into())
}

fn failure(code: i32) -> &'static str {
    match code {
        127 => "远端找不到 ip 命令，请检查 iproute2 安装和命令路径",
        126 => "远端无法执行 ip，请检查当前账号权限",
        124 => "读取网络接口超时，请稍后手动刷新",
        255 => "连接已断开，请重新连接",
        _ => "读取网络接口失败，请检查远端 iproute2 版本和当前账号权限",
    }
}

// Flattening extra iproute2 metadata requires objects (never positional
// arrays). Validate decoded strings even in fields that won't reach IPC.
#[derive(Deserialize)]
struct Link {
    ifindex: u32,
    ifname: String,
    #[serde(default)]
    altnames: Vec<String>,
    // Free-form description, independent of the namespace used by altnames.
    #[serde(default)]
    ifalias: String,
    // References may repeat or point outside the dump. They don't declare names.
    #[serde(default, rename = "link", deserialize_with = "reference_name")]
    _link: (),
    #[serde(default, rename = "master", deserialize_with = "reference_name")]
    _master: (),
    #[serde(default, rename = "link_index")]
    _link_index: u32,
    #[serde(rename = "flags", deserialize_with = "admin_up")]
    up: bool,
    // Mode reference counts are independent of the administrative UP flag.
    #[serde(default, rename = "promiscuity")]
    _promiscuity: u32,
    #[serde(default, rename = "allmulti")]
    _allmulti: u32,
    operstate: String,
    link_type: String,
    #[serde(default, deserialize_with = "present")]
    address: Option<String>,
    #[serde(default, rename = "mtu", deserialize_with = "present")]
    _mtu: Option<NonZeroU32>,
    // Reported bounds can be zero even though the current MTU cannot.
    #[serde(default, rename = "min_mtu")]
    _min_mtu: u32,
    #[serde(default, rename = "max_mtu")]
    _max_mtu: u32,
    // Queue length and counts are independent optional unsigned attributes.
    #[serde(default, rename = "txqlen")]
    _txqlen: u32,
    #[serde(default, rename = "num_rx_queues")]
    _num_rx_queues: u32,
    #[serde(default, rename = "num_tx_queues")]
    _num_tx_queues: u32,
    #[serde(default, rename = "stats")]
    _stats: Statistics<u32>,
    #[serde(default, rename = "stats64")]
    _stats64: Statistics<u64>,
    addr_info: Vec<Address>,
    #[serde(flatten)]
    _extra: Metadata,
}

#[derive(Deserialize)]
struct Address {
    family: String,
    local: String,
    prefixlen: u8,
    #[serde(default)]
    label: String,
    #[serde(default, rename = "metric")]
    _metric: u32,
    // Optional lifetimes are unsigned seconds, including u32::MAX for forever.
    // Validate the representation without computing expiry times.
    #[serde(default, rename = "valid_life_time")]
    _valid_life_time: u32,
    #[serde(default, rename = "preferred_life_time")]
    _preferred_life_time: u32,
    #[serde(flatten)]
    _extra: Metadata,
}

// An absent field is allowed. An explicit null isn't.
fn present<'de, T: Deserialize<'de>, D: de::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

// iproute2 can include 32- or 64-bit link statistics. Validate each snapshot
// independently: counters may wrap or reset, and never enter the display data.
#[derive(Default, Deserialize)]
struct Statistics<T: Default> {
    #[serde(default, rename = "rx")]
    _rx: Counters<T>,
    #[serde(default, rename = "tx")]
    _tx: Counters<T>,
    #[serde(flatten)]
    _extra: Metadata,
}

#[derive(Default)]
struct Counters<T>(PhantomData<T>);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Counters<T> {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        d.deserialize_map(Self(PhantomData))
    }
}

impl<'de, T: Deserialize<'de>> de::Visitor<'de> for Counters<T> {
    type Value = Self;

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a map of unsigned link counters")
    }

    fn visit_map<M: de::MapAccess<'de>>(self, map: M) -> std::result::Result<Self, M::Error> {
        check_fields::<T, _>(map)?;
        Ok(self)
    }
}

// Validate and discard extra fields as they are decoded. Collecting them
// into Value first would let a duplicate key hide an invalid earlier value.
fn check_fields<'de, T: Deserialize<'de>, M: de::MapAccess<'de>>(
    mut map: M,
) -> std::result::Result<(), M::Error> {
    let mut seen = HashSet::new();
    while let Some(key) = map.next_key::<String>()? {
        if !valid_text(&key, MAX_METADATA_BYTES) || !seen.insert(key) {
            return Err(de::Error::custom(INVALID));
        }
        map.next_value::<T>()?;
    }
    Ok(())
}

#[derive(Default)]
struct Metadata;

impl<'de> Deserialize<'de> for Metadata {
    fn deserialize<D: de::Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        d.deserialize_any(Self)
    }
}

impl<'de> de::Visitor<'de> for Metadata {
    type Value = Self;

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("iproute2 metadata")
    }

    fn visit_map<M: de::MapAccess<'de>>(self, map: M) -> std::result::Result<Self, M::Error> {
        check_fields::<Self, _>(map)?;
        Ok(self)
    }

    fn visit_seq<S: de::SeqAccess<'de>>(self, mut seq: S) -> std::result::Result<Self, S::Error> {
        while seq.next_element::<Self>()?.is_some() {}
        Ok(self)
    }

    fn visit_str<E: de::Error>(self, s: &str) -> std::result::Result<Self, E> {
        if !valid_text(s, MAX_METADATA_BYTES) { return Err(E::custom(INVALID)); }
        Ok(self)
    }

    fn visit_unit<E>(self) -> std::result::Result<Self, E> { Ok(self) }
    fn visit_bool<E>(self, _: bool) -> std::result::Result<Self, E> { Ok(self) }
    fn visit_u64<E>(self, _: u64) -> std::result::Result<Self, E> { Ok(self) }
    fn visit_i64<E>(self, _: i64) -> std::result::Result<Self, E> { Ok(self) }
    fn visit_f64<E>(self, _: f64) -> std::result::Result<Self, E> { Ok(self) }
}

fn is_noncharacter(c: char) -> bool {
    // Unicode reserves this block and the last two code points of every plane.
    matches!(c, '\u{fdd0}'..='\u{fdef}') || (c as u32 & 0xffff) >= 0xfffe
}

// Check decoded text so a JSON escape cannot hide an invisible character
// between otherwise identical interface names or metadata keys.
fn valid_text(s: &str, max_bytes: usize) -> bool {
    s.len() <= max_bytes && !contains_text_controls(s) &&
        !s.chars().any(|c| is_noncharacter(c) || matches!(c,
            '\u{00ad}' | '\u{034f}' | '\u{17b4}'..='\u{17b5}' | // Khmer inherent vowels.
            '\u{180e}' | '\u{200b}'..='\u{200d}' |
            '\u{2060}'..='\u{2065}' | '\u{206a}'..='\u{206f}' |
            '\u{feff}' | '\u{fff0}'..='\u{fffb}' |
            '\u{13430}'..='\u{1343f}' | // Egyptian hieroglyph format controls.
            '\u{1bca0}'..='\u{1bca3}' | // Shorthand format controls.
            '\u{1d173}'..='\u{1d17a}' | // Musical formatting controls.
            // Tags and reserved default-ignorables, excluding variation selectors.
            '\u{e0000}'..='\u{e00ff}' | '\u{e01f0}'..='\u{e0fff}'))
}

fn valid_name(name: &str, max_bytes: usize) -> bool {
    valid_text(name, max_bytes) && !matches!(name, "." | "..") &&
        !name.contains(['/', ':']) && !name.contains(char::is_whitespace) &&
        // Hangul fillers, blank Braille and selectors need other name content.
        name.chars().any(|c| !matches!(c,
            '\u{115f}' | '\u{1160}' | '\u{3164}' | '\u{ffa0}' | '\u{2800}' |
            '\u{180b}'..='\u{180d}' | '\u{180f}' |
            '\u{fe00}'..='\u{fe0f}' | '\u{e0100}'..='\u{e01ef}'))
}

fn reference_name<'de, D: de::Deserializer<'de>>(d: D) -> std::result::Result<(), D::Error> {
    let name = String::deserialize(d)?;
    if !valid_name(&name, MAX_NAME_BYTES) {
        return Err(de::Error::custom(INVALID));
    }
    Ok(())
}

// Primary and alternative names share one Linux network namespace. Borrow
// the decoded strings for this check before moving the primary names to IPC.
fn validate_identities(links: &[Link]) -> Result<()> {
    let mut indexes = HashSet::new();
    let mut names = HashSet::new();
    for link in links {
        if link.ifindex == 0 || !indexes.insert(link.ifindex) ||
            !valid_name(&link.ifname, MAX_NAME_BYTES) || !names.insert(&link.ifname) {
            return Err(INVALID.into());
        }
        for name in &link.altnames {
            if !valid_name(name, MAX_ALT_NAME_BYTES) || !names.insert(name) {
                return Err(INVALID.into());
            }
        }
    }
    Ok(())
}

fn known_flag(flag: &str) -> bool {
    matches!(flag,
        "LOOPBACK" | "BROADCAST" | "POINTOPOINT" | "MULTICAST" | "NOARP" | "ALLMULTI" |
        "PROMISC" | "MASTER" | "SLAVE" | "DEBUG" | "DYNAMIC" | "AUTOMEDIA" | "PORTSEL" |
        "NOTRAILERS" | "UP" | "LOWER_UP" | "DORMANT" | "ECHO" | "NO-CARRIER" | "RUNNING")
}

// Reject oversized or duplicate flag lists as we read them. A compact dump
// can contain a large number of tiny strings within the byte limit.
fn admin_up<'de, D: de::Deserializer<'de>>(d: D) -> std::result::Result<bool, D::Error> {
    struct Flags;
    impl<'de> de::Visitor<'de> for Flags {
        type Value = bool;

        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("an array of interface flags")
        }

        fn visit_seq<S: de::SeqAccess<'de>>(self, mut seq: S) -> std::result::Result<bool, S::Error> {
            let mut seen = HashSet::new();
            while let Some(flag) = seq.next_element::<String>()? {
                if seen.len() >= 32 || !known_flag(&flag) || !seen.insert(flag) {
                    return Err(de::Error::custom(INVALID));
                }
            }
            Ok(seen.contains("UP"))
        }
    }
    d.deserialize_seq(Flags)
}

fn mac_address(kind: &str, address: Option<String>) -> Result<Option<String>> {
    let Some(value) = address else { return Ok(None); };
    // Check fixed-width link types before accepting a tunnel's IP address.
    let octets = match kind {
        "infiniband" => 20,
        "ether" | "loopback" => 6,
        _ if value.parse::<IpAddr>().is_ok() => return Ok(None),
        _ => 6,
    };
    if value.len() != octets * 3 - 1 || !value.split(':').all(|part|
        part.len() == 2 && part.bytes().all(|b| b.is_ascii_hexdigit())) {
        return Err(INVALID.into());
    }
    Ok((octets == 6 && kind != "loopback").then_some(value))
}

fn interface(link: Link) -> Result<NetworkInterface> {
    if !matches!(link.operstate.as_str(), "UP" | "DOWN" | "UNKNOWN" | "NOTPRESENT" |
        "LOWERLAYERDOWN" | "TESTING" | "DORMANT") ||
        !valid_text(&link.ifalias, MAX_IFALIAS_BYTES) ||
        link.link_type.is_empty() || link.link_type.len() > 32 ||
        !link.link_type.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)) {
        return Err(INVALID.into());
    }
    if link.addr_info.len() > MAX_ADDRESSES {
        return Err("单个网络接口超过 128 个地址限制，未更新列表".into());
    }
    // IFF_UP is the administrative state. A loopback interface may be
    // enabled with operstate UNKNOWN, or a cable may be unplugged.
    let mut row = NetworkInterface {
        name: link.ifname,
        up: link.up,
        oper_state: link.operstate,
        mac: mac_address(&link.link_type, link.address)?,
        ipv4: Vec::new(),
        ipv6: Vec::new(),
    };
    for addr in link.addr_info {
        // IFA_LABEL shares IFNAMSIZ with the link name, but can repeat and
        // include an alias suffix such as ":1".
        if addr.local.len() > 45 || !valid_text(&addr.label, MAX_NAME_BYTES) {
            return Err(INVALID.into());
        }
        let target = match (addr.family.as_str(), addr.local.parse::<IpAddr>()) {
            ("inet", Ok(IpAddr::V4(_))) if addr.prefixlen <= 32 => &mut row.ipv4,
            ("inet6", Ok(IpAddr::V6(_))) if addr.prefixlen <= 128 => &mut row.ipv6,
            _ => return Err(INVALID.into()),
        };
        target.push(format!("{}/{}", addr.local, addr.prefixlen));
    }
    Ok(row)
}

fn parse(output: &str, code: i32) -> Result<Vec<NetworkInterface>> {
    if output.len() as u64 > MAX_OUTPUT { return Err("网络接口列表超过 512 KiB 限制".into()); }
    if code != 0 { return Err(failure(code).into()); }
    if output.split('\n').any(contains_text_controls) { return Err(INVALID.into()); }
    let links: Vec<Link> = serde_json::from_str(output).map_err(|_| INVALID)?;
    if links.len() > MAX_INTERFACES { return Err("网络接口列表超过 1024 项限制".into()); }
    validate_identities(&links)?;
    links.into_iter().map(interface).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn link(index: u32) -> Value {
        json!({
            "ifindex":index, "ifname":format!("demo{index}"), "flags":["BROADCAST","UP","LOWER_UP"],
            "mtu":1500, "operstate":"UP", "group":"default", "link_type":"ether",
            "address":"02:00:00:00:00:0a", "broadcast":"ff:ff:ff:ff:ff:ff",
            "addr_info":[
                {"family":"inet", "local":"192.0.2.10", "prefixlen":24, "scope":"global"},
                {"family":"inet6", "local":"2001:db8::10", "prefixlen":64, "valid_life_time":4294967295u32}
            ]
        })
    }

    fn reply(rows: Value) -> Result<Vec<NetworkInterface>> {
        parse(&rows.to_string(), 0)
    }

    #[test]
    fn fixed_desktop_query_is_rejected_by_mcp() {
        assert_eq!(COLLECT, "env LC_ALL=C ip -j address show");
        let id = ("serverId", Some("demo"));
        assert!(ops_core::mcp::validate("list_interfaces", [id]).is_err());
        for command in [COLLECT, "ip -j address show", "ip"] {
            assert!(ops_core::allowed_command(command).is_err());
            assert!(ops_core::mcp::validate("exec_command", [id, ("command", Some(command))]).is_err());
        }
    }

    #[test]
    fn returns_only_display_fields_and_keeps_admin_state_separate() {
        let mut down = link(2);
        down["flags"] = json!(["BROADCAST"]);
        down["operstate"] = json!("DOWN");
        down["addr_info"] = json!([]);
        let lo = json!({"ifindex":3,"ifname":"lo","flags":["LOOPBACK","UP","LOWER_UP"],
            "link_type":"loopback","address":"00:00:00:00:00:00","operstate":"UNKNOWN",
            "addr_info":[{"family":"inet6","local":"::1","prefixlen":128}]});
        let tun = json!({"ifindex":4,"ifname":"tun0","flags":["NO-CARRIER","UP"],
            "operstate":"DOWN","link_type":"none","addr_info":[]});
        let rows = reply(json!([link(1),down,lo,tun])).unwrap();
        assert_eq!(json!(rows), json!([
            {"name":"demo1","up":true,"operState":"UP","mac":"02:00:00:00:00:0a",
             "ipv4":["192.0.2.10/24"],"ipv6":["2001:db8::10/64"]},
            {"name":"demo2","up":false,"operState":"DOWN","mac":"02:00:00:00:00:0a","ipv4":[],"ipv6":[]},
            {"name":"lo","up":true,"operState":"UNKNOWN","mac":null,"ipv4":[],"ipv6":["::1/128"]},
            {"name":"tun0","up":true,"operState":"DOWN","mac":null,"ipv4":[],"ipv6":[]}
        ]));
        assert_eq!(mac_address("ipip", Some("192.0.2.11".into())).unwrap(), None);
        assert_eq!(mac_address("infiniband", Some(["00"; 20].join(":"))).unwrap(), None);
    }

    #[test]
    fn requires_success_and_a_complete_json_array_even_for_zero_interfaces() {
        assert!(parse("[]\n", 0).unwrap().is_empty());
        for text in ["", "\n", "[", "{}", "[null]", "[] warning", "[]\n[]", "[{}]",
                     r#"[[1,"if0",["UP"],"UP","none",[]]]"#] {
            assert!(parse(text, 0).is_err());
        }
        for (code, reason) in [(127,"找不到 ip"),(126,"权限"),(124,"超时"),(255,"断开"),(1,"失败")] {
            assert!(parse("[]", code).is_err());
            let err = parse("private-fixture 192.0.2.10", code).unwrap_err();
            assert!(err.contains(reason));
            assert!(!err.contains("private-fixture") && !err.contains("192.0.2.10"));
        }
        assert_eq!(parse("private-fixture", 0).unwrap_err(), INVALID);
    }

    #[test]
    fn duplicate_identity_or_bad_link_rejects_the_whole_batch() {
        for (key, value) in [
            ("ifname",json!("demo1")), ("ifindex",json!(1)), ("ifindex",json!(0)),
            ("ifname",json!("")), ("ifname",json!("..")), ("ifname",json!("bad/name")),
            ("ifname",json!("demo 1")), ("ifname",json!("a:b")), ("link_type",json!("bad type")),
            ("operstate",json!("disabled")), ("flags",json!("UP")), ("flags",json!(["UP","UP"])),
            ("flags",json!(["up"])), ("flags",json!(["DOWN"])), ("address",Value::Null),
            ("address",json!("02:00:00:00:00:gx")), ("address",json!("01:2:03:04:05:06")),
            ("address",json!("192.0.2.20")), ("address",json!("02:00:00:00:00:00:00")),
            ("addr_info",Value::Null), ("addr_info",json!({})),
        ] {
            let mut bad = link(2);
            bad[key] = value;
            assert!(reply(json!([link(1), bad])).is_err(), "{key}");
        }
        for required in ["ifindex","ifname","flags","link_type","operstate","addr_info"] {
            let mut bad = link(2);
            bad.as_object_mut().unwrap().remove(required);
            assert!(reply(json!([link(1),bad])).is_err(), "{required}");
        }
        let data = json!([link(1)]).to_string();
        for key in ["ifname", "flags", "address", "family", "local", "prefixlen"] {
            let pattern = format!("\"{key}\":");
            let bad = data.replacen(&pattern, &format!("{pattern}null,{pattern}"), 1);
            assert!(parse(&bad, 0).is_err());
        }
    }

    #[test]
    fn validates_ip_families_prefixes_and_address_objects_as_a_batch() {
        let mut row = link(2);
        row["addr_info"] = json!([
            {"family":"inet","local":"192.0.2.1","prefixlen":0},
            {"family":"inet","local":"198.51.100.10","prefixlen":32},
            {"family":"inet6","local":"2001:db8::1","prefixlen":128}
        ]);
        assert_eq!(reply(json!([row])).unwrap()[0].ipv4, ["192.0.2.1/0","198.51.100.10/32"]);
        for (key, value) in [
            ("family",json!("ip")), ("family",json!("inet6")), ("local",json!("2001:db8::2")),
            ("local",json!("192.0.2.256")), ("local",json!("192.0.2.1/24")), ("local",Value::Null),
            ("prefixlen",json!(-1)), ("prefixlen",json!(33)), ("prefixlen",json!("24")), ("prefixlen",json!(0.5)),
        ] {
            let mut bad = link(2);
            bad["addr_info"][0][key] = value;
            assert!(reply(json!([link(1),bad])).is_err(), "{key}");
        }
        for bad in [json!({"family":"inet6","local":"::1","prefixlen":129}),
                    json!({"family":"inet6","local":"2001:db8::z","prefixlen":64}),
                    json!({"family":"inet6","local":"::1"}), json!(["inet","192.0.2.1",24])] {
            row["addr_info"][2] = bad;
            assert!(reply(json!([link(1),row])).is_err());
        }
    }

    #[test]
    fn rejects_invalid_utf8_and_controls_even_escaped_in_unused_metadata() {
        assert!(read_output(&[0xff][..]).is_err());
        assert!(parse("[\t]", 0).is_err());
        for c in ['\0','\t','\x1b','\r','\n','\x7f','\u{85}','\u{061c}','\u{200f}',
                  '\u{2028}','\u{2029}','\u{202d}','\u{202e}','\u{2066}','\u{2069}'] {
            let mut bad = link(2);
            bad["ifname"] = json!(format!("net{c}0"));
            assert!(reply(json!([link(1),bad])).is_err());
            let mut bad = link(2);
            bad["addr_info"][0]["label"] = json!([{"value":format!("lab{c}")}]);
            assert!(reply(json!([link(1),bad])).is_err());
        }
        let escaped = json!([link(1)]).to_string().replace("demo1", r"demo\u202e");
        assert!(parse(&escaped, 0).is_err());
    }

    #[test]
    fn rejects_duplicate_metadata_keys_before_values_can_be_overwritten() {
        let data = json!([link(1)]).to_string();
        for fields in [r#""alias":"\u202e","alias":"ok""#, r#""nested":{"key":"x","key":"y"}"#,
                       r#""\u200e":"value""#, r#""valid_life_time":1,"valid_life_time":2"#] {
            let bad = data.replace(r#""scope":"global""#, fields);
            assert_eq!(parse(&bad, 0).unwrap_err(), INVALID);
        }
        let valid = data.replace(r#""scope":"global""#, r#""nested":[true,0,0.5,-1,null,{"key":"ok"}]"#);
        assert!(parse(&valid, 0).is_ok());
    }

    #[test]
    fn limits_text_in_utf8_bytes() {
        let mut row = link(1);
        row["ifname"] = json!("网".repeat(5));
        row["link_type"] = json!("a".repeat(32));
        row["alias"] = json!("x".repeat(256));
        assert!(reply(json!([row])).is_ok());
        for (key, n) in [("ifname",16), ("link_type",33), ("alias",257)] {
            let mut bad = row.clone();
            bad[key] = json!("x".repeat(n-3)+"网");
            assert!(reply(json!([bad])).is_err());
        }
    }

    #[test]
    fn limits_combined_output_before_utf8_decoding() {
        let exact = " ".repeat(MAX_OUTPUT as usize - 2) + "[]";
        assert!(parse(&read_output(exact.as_bytes()).unwrap(), 0).unwrap().is_empty());
        let large = exact + "\n";
        assert!(read_output(large.as_bytes()).unwrap_err().contains("512 KiB"));
        assert!(parse(&large, 0).unwrap_err().contains("512 KiB"));
    }

    #[test]
    fn malformed_utf8_after_a_closed_array_is_not_an_empty_snapshot() {
        use std::io::Read;

        // Stray continuation, overlong NUL, surrogate, and above U+10FFFF.
        let tails: [&[u8]; 4] = [b"\x80", b"\xc0\x80", b"\xed\xa0\x80", b"\xf4\x90\x80\x80"];
        let mut prefix = b"[]".to_vec();
        prefix.resize(MAX_OUTPUT as usize, b' ');
        for tail in tails {
            let split = prefix.len() - tail.len();
            let exact = &prefix[..split];
            assert_eq!(read_output(exact.chain(tail)).unwrap_err(), INVALID);
            let over = &prefix[..split + 1];
            assert!(read_output(over.chain(tail)).unwrap_err().contains("512 KiB"));
        }
    }

    #[test]
    fn incomplete_utf8_in_a_late_name_fails_at_the_byte_reader() {
        // parse_output takes &str, so only the reader can see these cuts.
        let data = json!([link(1), link(2)]).to_string();
        for ch in ['é', '网', '𠀀'] {
            let output = data.replace("demo2", &format!("net{ch}"));
            let start = output.find(ch).unwrap();
            let bytes = output.as_bytes();
            for offset in 1..ch.len_utf8() {
                assert_eq!(read_output(&bytes[..start + offset]).unwrap_err(), INVALID);
            }
            assert_eq!(read_output(bytes).unwrap(), output);
        }
    }

    #[test]
    fn read_failure_is_not_eof_even_after_a_complete_array() {
        use std::io::{self, Read};

        struct FailedRead(io::ErrorKind);
        impl Read for FailedRead {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::new(self.0, "fixture-only diagnostic"))
            }
        }

        let complete = json!([link(1)]).to_string();
        for prefix in ["", "[", "[]\n", &complete] {
            for kind in [io::ErrorKind::TimedOut, io::ErrorKind::UnexpectedEof] {
                let error = read_output(prefix.as_bytes().chain(FailedRead(kind))).unwrap_err();
                assert!(!error.contains("fixture-only"));
                assert_eq!(error.contains("超时"), kind == io::ErrorKind::TimedOut);
            }
        }
    }

    #[test]
    fn limits_interfaces_independently_of_bytes() {
        let mut links: Vec<_> = (1..=MAX_INTERFACES as u32).map(link).collect();
        assert_eq!(reply(json!(links)).unwrap().len(), MAX_INTERFACES);
        links.push(link(2000));
        assert!(reply(json!(links)).unwrap_err().contains("1024"));
    }

    #[test]
    fn address_limit_combines_ipv4_and_ipv6_per_interface() {
        let mut row = link(1);
        row["addr_info"] = Value::Array((1..=MAX_ADDRESSES).map(|i| json!({
            "family":"inet6", "local":format!("2001:db8::{i:x}"), "prefixlen":64
        })).collect());
        assert_eq!(reply(json!([link(2), row])).unwrap()[1].ipv6.len(), MAX_ADDRESSES);
        row["addr_info"].as_array_mut().unwrap().push(link(1)["addr_info"][0].take());
        assert!(reply(json!([link(2),row])).unwrap_err().contains("128"));
    }
}

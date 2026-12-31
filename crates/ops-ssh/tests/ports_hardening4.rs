//! Synthetic merged output only. No ss process or SSH channel.
use ops_ssh::ListeningPort;
use serde_json::json;

const END: &str = "HARBOR_PORTS_END\n";
const TCP: &str = "tcp LISTEN 0 128 192.0.2.8:443 0.0.0.0:*";
const UDP: &str = "udp UNCONN 0 0 [::]:53 [::]:*";
const INVALID: &str = "监听端口列表格式异常或字段超限，请检查远端 iproute2 的 ss 版本";
const BLANKS: [char; 5] = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{2800}'];

fn sockets(rows: &str) -> Vec<ListeningPort> {
    ListeningPort::parse_output(&format!("{rows}\n{END}"), 0).unwrap()
}

#[track_caller]
fn reject(row: &str) {
    let output = format!("{TCP}\n{row}\n{UDP}\n{END}");
    assert_eq!(ListeningPort::parse_output(&output, 0).err().as_deref(), Some(INVALID));
}

fn second_owner(name: &str) -> String {
    format!(r#"{TCP} users:(("网关",pid=7,fd=0),("{name}",pid=0000000007,fd=1))"#)
}

#[test]
fn khmer_and_hieroglyph_controls_cannot_disguise_a_duplicate() {
    for c in ('\u{17b4}'..='\u{17b5}').chain('\u{13430}'..='\u{1343f}') {
        reject(&second_owner(&format!("网{c}关")));
    }
}

#[test]
fn adjacent_characters_and_literal_escape_text_are_not_decoded_or_removed() {
    let name = "服务\u{17b3}\u{17b6}\u{1342f}\u{13440}\\u17b4\\U00013430";
    let rows = sockets(&second_owner(name));
    assert_eq!(json!(rows)[0]["processes"], json!([
        {"pid":7, "name":name}, {"pid":7, "name":"网关"}
    ]));
}

#[test]
fn fillers_and_blank_braille_cannot_supply_the_only_content() {
    for c in BLANKS {
        reject(&second_owner(&c.to_string()));
        reject(&second_owner(&format!(" \u{200d}{c}\u{e0100}\u{3000}")));
    }
    reject(&second_owner(&BLANKS.iter().collect::<String>()));
}

#[test]
fn fillers_in_a_name_count_towards_the_limit_and_the_deduplication_key() {
    for c in BLANKS {
        let name = format!("网{}关", c.to_string().repeat(83));
        assert_eq!(name.len(), 255);
        let row = second_owner(&name);
        let rows = json!(sockets(&format!("{row}\n{row}")));
        assert_eq!(rows[0], rows[1]);
        let owners = rows[0]["processes"].as_array().unwrap();
        assert_eq!(owners.len(), 2);
        for original in ["网关", &name] {
            assert!(owners.contains(&json!({"pid":7, "name":original})));
        }
        reject(&second_owner(&(name + "x")));
    }
}

#[test]
fn a_command_ending_in_ss_is_not_a_missing_ss_diagnostic() {
    let generic = ListeningPort::parse_output("", 1).unwrap_err();
    let denied = ListeningPort::parse_output("", 126).unwrap_err();
    let missing = ListeningPort::parse_output("", 127).unwrap_err();
    for text in ["process: not found", "sh: less: command not found", "check-ss: not found"] {
        assert_eq!(ListeningPort::parse_output(text, 1).unwrap_err(), generic);
        let output = format!("{text}\nss: permission denied\n{TCP} users:((\"ss: not found");
        assert_eq!(ListeningPort::parse_output(&output, 1).unwrap_err(), denied);
    }
    for text in ["SS: NOT FOUND", "sh: 1: ss: command not found", "/usr/bin/ss: not found"] {
        let output = format!("process: not found\n{text}");
        assert_eq!(ListeningPort::parse_output(&output, 1).unwrap_err(), missing);
    }
}

#[test]
fn missing_or_injected_marker_bytes_are_invalid_even_before_an_intact_marker() {
    for prefix in ["", &format!("{UDP}\n")] {
        for i in 0..END.len() {
            let (left, right) = END.split_at(i);
            let deleted = format!("{prefix}{left}{}", &right[1..]);
            assert!(ListeningPort::parse_output(&deleted, 0).is_err());
            let repeated = format!("{deleted}{END}");
            assert_eq!(ListeningPort::parse_output(&repeated, 0).unwrap_err(), INVALID);
            for insert in ["\n", "\r", "\0", "\u{17b5}", "\u{13430}", "\u{2800}"] {
                let output = format!("{prefix}{left}{insert}{right}");
                assert!(ListeningPort::parse_output(&output, 0).is_err());
            }
        }
    }
}

#[test]
fn whitespace_only_responses_still_obey_the_byte_limit_before_exit_status() {
    let mut output = "\u{3000} ".repeat(128 * 1024);
    assert_eq!(output.len(), 512 * 1024);
    for code in [0, 1, 124, 255] {
        let empty = ListeningPort::parse_output("", code).unwrap_err();
        assert_eq!(ListeningPort::parse_output(&output, code).unwrap_err(), empty);
    }
    output.push(' ');
    for code in [0, 1, 124, 255] {
        let error = ListeningPort::parse_output(&output, code).unwrap_err();
        assert_eq!(error, "监听端口列表超过 512 KiB 限制");
    }
}

#[test]
fn ascii_column_padding_cannot_be_replaced_with_controls_or_unicode_spaces() {
    let row = second_owner("代理");
    for (offset, _) in row.match_indices(' ') {
        for c in ('\0'..='\x1f')
            .chain('\x7f'..='\u{9f}')
            .chain(['\u{a0}', '\u{2003}', '\u{202f}', '\u{3000}'])
        {
            let mut changed = row.clone();
            changed.replace_range(offset..=offset, &c.to_string());
            reject(&changed);
        }
    }
}

#[test]
fn every_octet_and_hextet_has_its_own_numeric_limit() {
    let row = |host: &str| format!("tcp LISTEN 0 0 {host}:65535 *:*");
    for (template, max, overflow) in [
        ("255.255.255.255", "255", "256"),
        ("[::FFFF:255.255.255.255%lo]", "255", "256"),
        ("[ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]", "ffff", "10000"),
    ] {
        assert_eq!(json!(sockets(&row(template)))[0]["address"], template);
        for (offset, _) in template.match_indices(max) {
            for bad in [overflow, "-1", "+1", "０", "18446744073709551616"] {
                let mut changed = template.to_owned();
                changed.replace_range(offset..offset + max.len(), bad);
                assert!(changed.len() <= 64);
                reject(&row(&changed));
            }
        }
    }
}

#[test]
fn last_descriptor_at_the_line_limit_can_be_distinct_duplicate_or_invalid() {
    const LINE: usize = 32 * 1024;
    let name = "层".repeat(85);
    let mut prefix = format!(r#"{UDP} users:(("{name}",pid=1,fd=0),"#);
    for pid in 2..=255 {
        prefix.push_str(&format!(r#"("worker",pid={pid},fd=1),"#));
    }
    let last = |pid: &str, fd: &str| format!(r#"("{name}",pid={pid},fd={fd})"#);
    let row = |tail: &str| {
        let full = format!("{prefix}{tail})");
        format!("{}{full}", " ".repeat(LINE - full.len()))
    };
    let distinct = row(&last("2147483647", "4294967295"));
    let duplicate = last("0000000001", "4294967295");
    let shared = row(&duplicate);
    assert_eq!(distinct.len(), LINE);
    assert_eq!(shared.len(), LINE);
    let rows = json!(sockets(&format!("{shared}\n{distinct}\n{shared}")));
    assert_eq!(rows[0], rows[2]);
    assert_eq!(rows[0]["processes"].as_array().unwrap().len(), 255);
    assert_eq!(rows[1]["processes"].as_array().unwrap().len(), 256);
    assert_eq!(rows[1]["processes"][255], json!({"pid":2147483647, "name":name}));
    reject(&format!(" {distinct}"));
    reject(&row(&format!("{duplicate},{duplicate}")));
    for bad in ["-2147483648", "2147483648", "4294967297", "00000000001"] {
        reject(&row(&last(bad, "0")));
    }
    for bad in ["-4294967296", "4294967296", "00000000000", &"9".repeat(20 * 1024)] {
        reject(&row(&last("0000000001", bad)));
    }
}

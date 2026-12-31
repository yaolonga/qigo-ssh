//! Synthetic merged replies only. No ss process or SSH connection.
use ops_ssh::ListeningPort;
use serde_json::json;

const END: &str = "HARBOR_PORTS_END\n";
const TCP: &str = "tcp LISTEN 0 128 *:65535 *:*";
const UDP: &str = "udp UNCONN 0 0 [::]:53 [::]:*";
const INVALID: &str = "监听端口列表格式异常或字段超限，请检查远端 iproute2 的 ss 版本";

#[track_caller]
fn reject(row: &str) {
    let reply = format!("{TCP}\n{row}\n{UDP}\n{END}");
    assert_eq!(ListeningPort::parse_output(&reply, 0).err().as_deref(), Some(INVALID));
}

fn shared(name: &str) -> String {
    format!(r#"{TCP} users:(("代理",pid=7,fd=0),("{name}",pid=0000000007,fd=1))"#)
}

#[test]
fn shorthand_format_controls_cannot_create_a_second_owner() {
    for c in '\u{1bca0}'..='\u{1bca3}' {
        reject(&shared(&format!("代{c}理")));
        reject(&shared(&c.to_string()));
    }
}

#[test]
fn reserved_default_ignorables_are_neither_content_nor_distinguishing_text() {
    // Unassigned members of Unicode 16.0 Default_Ignorable_Code_Point.
    for c in ['\u{2065}', '\u{e0000}'].into_iter()
        .chain('\u{fff0}'..='\u{fff8}')
        .chain('\u{e0002}'..='\u{e001f}')
        .chain('\u{e0080}'..='\u{e00ff}')
        .chain('\u{e01f0}'..='\u{e0fff}')
    {
        reject(&shared(&format!(" \u{200d}{c}\u{e0100}")));
        reject(&shared(&format!("代{c}理")));
    }
}

#[test]
fn neighboring_selectors_keep_their_bytes_and_distinct_owner_names() {
    let prefix = format!("{}文", "🦀".repeat(62));
    let first = format!("{prefix}\u{e0100}");
    let last = format!("{prefix}\u{e01ef}");
    assert_eq!((first.len(), last.len()), (255, 255));
    let row = format!(
        r#"{TCP} users:(("{last}",pid=7,fd=0),("{first}",pid=07,fd=1),("{last}",pid=007,fd=2))"#
    );
    let reply = format!("{row}\n{END}");
    let rows = ListeningPort::parse_output(&reply, 0).unwrap();
    assert_eq!(json!(rows)[0]["processes"], json!([
        {"name":first,"pid":7}, {"name":last,"pid":7}
    ]));
    reject(&shared(&format!("{last}x")));
    let literal = "\u{1bc9f}\\u2065\\U0001BCA0\\U000E01F0";
    let reply = format!("{}\n{END}", shared(literal));
    let rows = ListeningPort::parse_output(&reply, 0).unwrap();
    assert_eq!(json!(rows)[0]["processes"][1]["name"], literal);
}

#[test]
fn controls_after_a_multibyte_name_are_invalid_even_in_quoted_text() {
    for c in ('\0'..='\x1f').chain('\x7f'..='\u{9f}')
        .chain(['\u{061c}', '\u{200e}', '\u{200f}', '\u{2028}', '\u{2029}'])
        .chain('\u{202a}'..='\u{202e}')
        .chain('\u{2066}'..='\u{2069}')
    {
        let name = format!("代理{}{c}", " ".repeat(255 - "代理".len() - c.len_utf8()));
        assert_eq!(name.len(), 255);
        reject(&shared(&name));
    }
}

fn failure(text: &str, code: i32) -> String {
    ListeningPort::parse_output(text, code).unwrap_err()
}

#[test]
fn a_marker_inside_a_truncated_owner_cannot_stand_for_an_empty_reply() {
    let incomplete = failure("", 0);
    let name = END.trim_end();
    let row = shared(name);
    let reply = format!("{row}\n{END}");
    let rows = ListeningPort::parse_output(&reply, 0).unwrap();
    assert_eq!(json!(rows)[0]["processes"][0]["name"], name);
    let (head, _) = row.split_once(name).unwrap();
    for prefix in ["", &format!("{UDP}\n")] {
        let cut = format!("{prefix}{head}{name}");
        assert_eq!(failure(&cut, 0), incomplete);
        assert_eq!(failure(&format!("{cut}\n"), 0), INVALID);
        assert_eq!(failure(&format!("{cut}\n{END}"), 0), INVALID);
    }
}

#[test]
fn longer_words_cannot_override_a_later_diagnostic() {
    let generic = failure("", 1);
    let closed = failure("", 255);
    for text in [
        "ss: not foundry", "sh: ss: command not found_2", "SS: NOT FOUND9",
        "accessPermission denied", "operation not permittedness", "timed outside",
        "connection closedown", "unbroken pipe", "broken pipeline", "代理timed out",
    ] {
        assert_eq!(failure(text, 1), generic, "{text}");
        assert_eq!(failure(&format!("{text}\nwrite: Broken pipe"), 1), closed, "{text}");
    }
}

#[test]
fn diagnostic_phrases_must_be_intact_but_can_have_punctuation() {
    for (phrase, code) in [
        ("ss: not found", 127), ("ss: command not found", 127),
        ("permission denied", 126), ("operation not permitted", 126),
        ("timed out", 124), ("connection closed", 255), ("broken pipe", 255),
    ] {
        let expected = failure("", code);
        let text = format!("shell:\t{}.\r\n{END}", phrase.to_ascii_uppercase());
        assert_eq!(failure(&text, 1), expected);
        for (cut, _) in phrase.char_indices().skip(1) {
            let (a, b) = phrase.split_at(cut);
            assert_eq!(failure(&format!("{a}\n{b}"), 1), failure("", 1));
        }
    }
}

#[test]
fn a_repeated_endpoint_at_socket_capacity_still_checks_both_queues() {
    let prefix = format!("{TCP}\n").repeat(2047);
    let parse = |recv: &str, send: &str| {
        let last = format!("tcp LISTEN {recv} {send} *:65535 *:*");
        let reply = format!("{prefix}{last:>32768}\n{END}");
        ListeningPort::parse_output(&reply, 0)
    };
    let max = "4294967295";
    let rows = parse(max, max).unwrap();
    assert_eq!(rows.len(), 2048);
    assert_eq!(json!(rows.first()), json!(rows.last()));
    for bad in ["4294967296", "-000000001", "-000000000", "00000000000", "1e00000000"] {
        assert_eq!(parse(bad, max).unwrap_err(), INVALID);
        assert_eq!(parse(max, bad).unwrap_err(), INVALID);
    }
}

#[test]
fn oversized_fields_cannot_hide_inside_an_exactly_full_line() {
    for (before, after) in [
        ("udp UNCONN 0 0 [fe80::1]%", ":53 [::]:*"),
        ("udp UNCONN 0 0 [::]:53 ", ":*"),
        ("udp UNCONN 0 0 [::]:53 [::]:* users:((\"", "\",pid=1,fd=0))"),
    ] {
        let field = "v".repeat(32 * 1024 - before.len() - after.len());
        let row = format!("{before}{field}{after}");
        assert_eq!(row.len(), 32 * 1024);
        reject(&row);
    }
}

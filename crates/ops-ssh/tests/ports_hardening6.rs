//! Synthetic ss replies only, with no process or network access.
use ops_ssh::ListeningPort;
use serde_json::json;

const END: &str = "HARBOR_PORTS_END\n";
const TCP: &str = "tcp LISTEN 0 128 *:443 *:*";
const UDP: &str = "udp UNCONN 0 0 [::]:53 [::]:*";
const INVALID: &str = "监听端口列表格式异常或字段超限，请检查远端 iproute2 的 ss 版本";

fn failure(output: &str, code: i32) -> String {
    ListeningPort::parse_output(output, code).unwrap_err()
}

#[track_caller]
fn reject(row: &str) {
    let reply = format!("{TCP}\n{row}\n{UDP}\n{END}");
    assert_eq!(ListeningPort::parse_output(&reply, 0).err().as_deref(), Some(INVALID));
}

fn shared(name: &str) -> String {
    format!(r#"{TCP} users:(("代理",pid=7,fd=0),("{name}",pid=07,fd=1))"#)
}

#[test]
fn noncharacters_cannot_supply_text_or_distinguish_owners() {
    // The BMP block and the last two code points of each Unicode plane.
    let ends = (0..=16).flat_map(|plane| [0xfffe, 0xffff].map(|low| (plane << 16) | low));
    for cp in (0xfdd0..=0xfdef).chain(ends) {
        let c = char::from_u32(cp).unwrap();
        reject(&shared(&format!(" \u{200d}{c}\u{fe0f}")));
        reject(&shared(&format!("代{c}理")));
    }
}

#[test]
fn noncharacter_neighbors_and_literal_escapes_keep_their_original_bytes() {
    let name = "a\u{fdcf}\u{fdf0}\u{fffd}\u{1fffd}\u{10fffd}\\uFFFF";
    let reply = format!("{}\n{END}", shared(name));
    let rows = ListeningPort::parse_output(&reply, 0).unwrap();
    assert_eq!(json!(rows)[0]["processes"], json!([
        {"name":name,"pid":7}, {"name":"代理","pid":7}
    ]));
}

#[test]
fn bare_cr_ends_owner_text_even_after_a_truncated_name() {
    for (phrase, code) in [
        ("ss: not found", 127), ("ss: command not found", 127),
        ("permission denied", 126), ("operation not permitted", 126),
        ("timed out", 124), ("connection closed", 255), ("broken pipe", 255),
    ] {
        let full = shared("ss: not found");
        let cut = format!("{UDP} users:((\"permission denied\\");
        for prefix in [&full, &cut] {
            let reply = format!("notice\r\n{prefix}\r{phrase}\n{full}\r{END}");
            assert_eq!(failure(&reply, 1), failure("", code), "{phrase}");
        }
    }
}

#[test]
fn diagnostic_line_breaks_are_distinct_from_escaped_text_and_success_framing() {
    let generic = failure("", 1);
    let hidden = shared(r"worker\rss: not found\rpermission denied");
    assert_eq!(failure(&hidden, 1), generic);
    assert_eq!(failure("ss: not\rfound\rpermission de\r\nnied", 1), generic);
    assert_eq!(failure("notice\rss: not found", 1), failure("", 127));

    let marker = END.trim_end();
    let empty = failure("", 0);
    for sep in ["\r", "\r\n", "\n\r", "\r\r\n"] {
        assert_eq!(failure(&format!("{marker}{sep}"), 0), empty);
        assert_eq!(failure(&format!("{sep}{END}"), 0), INVALID);
        assert_eq!(failure(&format!("{hidden}{sep}{END}"), 0), INVALID);
    }
}

#[test]
fn diagnostics_at_the_byte_limit_still_respect_exit_and_phrase_priority() {
    let head = format!("broken pipe\r\n{TCP} users:((\"ss: not found ");
    let tail = "\rpermission denied";
    let mut reply = format!("{head}{}{tail}", "x".repeat(512 * 1024 - head.len() - tail.len()));
    assert_eq!(reply.len(), 512 * 1024);
    assert_eq!(failure(&reply, 124), failure("", 124));
    assert_eq!(failure(&reply, 1), failure("", 126));
    reply.push('\n');
    for code in [1, 124] {
        assert_eq!(failure(&reply, code), "监听端口列表超过 512 KiB 限制");
    }
}

#[test]
fn a_full_unpadded_owner_list_ends_at_the_last_byte_of_the_line() {
    // Fill the entire line with fields, so the last byte must be the closing ')'.
    let owner = |name: &str| format!(r#"("{name}",pid=2147483647,fd=4294967295)"#);
    let repeated = "界".repeat(31);
    let mut entries = vec![owner(&repeated); 256];
    entries[0] = owner(&"界".repeat(85));
    entries[255] = owner(&"x".repeat(150));
    let row = format!("{UDP} users:({})", entries.join(","));
    assert_eq!(row.len(), 32 * 1024);
    let reply = format!("{row}\n{row}\n{END}");
    let rows = json!(ListeningPort::parse_output(&reply, 0).unwrap());
    assert_eq!(rows[0], rows[1]);
    assert_eq!(rows[0]["processes"].as_array().unwrap().len(), 3);
    assert_eq!(rows[0]["processes"][1], json!({"name":repeated,"pid":2147483647}));
    reject(&row[..row.len() - 1]);
    reject(&row.replacen('x', "xx", 1));
}

#[test]
fn valid_duplicates_on_both_sides_cannot_mask_a_bad_middle_descriptor() {
    let good = r#"("甲",pid=1,fd=0)"#;
    let row = |pid: &str, fd: &str| {
        format!(r#"{TCP} users:({good},("甲",pid={pid},fd={fd}),{good})"#)
    };
    let reply = format!("{}\n{END}", row("0000000001", "4294967295"));
    let rows = ListeningPort::parse_output(&reply, 0).unwrap();
    assert_eq!(json!(rows)[0]["processes"], json!([{"name":"甲","pid":1}]));
    for pid in ["2147483648", "4294967297", "-000000001", "00000000001", "1\u{202e}"] {
        reject(&row(pid, "0"));
    }
    for fd in ["4294967296", "-000000000", "00000000000", "0\0", ""] {
        reject(&row("0000000001", fd));
    }
    reject(&row(&"0".repeat(30 * 1024), "0"));
}

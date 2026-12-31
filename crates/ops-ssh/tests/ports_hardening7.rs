//! In-memory ss output only.
use ops_ssh::ListeningPort;

const END: &str = "HARBOR_PORTS_END\n";

#[test]
fn removing_owner_text_must_not_create_a_word_boundary() {
    let error = |text: &str, code| ListeningPort::parse_output(text, code).unwrap_err();
    for (phrase, code) in [
        ("ss: not found", 127), ("ss: command not found", 127),
        ("permission denied", 126), ("operation not permitted", 126),
        ("timed out", 124), ("connection closed", 255), ("broken pipe", 255),
    ] {
        for field in [r#"users:(("ss: not found"#, r#"users:(("代理",pid=1,fd=0))"#] {
            let joined = format!("{phrase}{field}");
            assert_eq!(error(&joined, 1), error("", 1), "{phrase}");
            assert_eq!(error(&format!("{joined}\rbroken pipe"), 1), error("", 255));
            assert_eq!(error(&format!("{phrase} {field}"), 1), error("", code));
        }
    }
}

#[test]
fn a_second_truncated_marker_invalidates_an_empty_snapshot() {
    assert!(ListeningPort::parse_output(END, 0).unwrap().is_empty());
    for cut in 1..END.len() {
        let reply = format!("{END}{}", &END[..cut]);
        assert!(ListeningPort::parse_output(&reply, 0).is_err(), "cut {cut}");
    }
}

#[test]
fn repeated_mapped_endpoints_validate_the_middle_port_and_final_scalar() {
    let prefix = "界".repeat(84);
    let row = |port: &str, last: char| format!(
        r#"udp UNCONN 0 0 ::ffff:192.0.2.7%lo:{port} :::* users:(("{prefix}{last}",pid=1,fd=0))"#
    );
    let good = row("65535", '\u{fffd}');
    let parse = |port, last| {
        ListeningPort::parse_output(&format!("{good}\n{}\n{good}\n{END}", row(port, last)), 0)
    };
    assert_eq!(parse("65535", '\u{fffd}').unwrap().len(), 3);
    for port in ["65536", "-1", "4294967297"] {
        assert!(parse(port, '\u{fffd}').is_err());
    }
    // 252-byte prefix plus a bidi override, a noncharacter or a 4-byte scalar.
    for last in ['\u{202e}', '\u{ffff}', '\u{10fffd}'] {
        assert!(parse("65535", last).is_err());
    }
}

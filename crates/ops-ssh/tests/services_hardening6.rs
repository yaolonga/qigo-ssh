//! Synthetic systemctl output only. Keep escaped keys and number spellings intact.
use ops_ssh::{ops_core::MAX_OUTPUT, Service};
use serde_json::{json, Value};

fn snapshot(extra: &str) -> String {
    format!(r#"[
        {{"unit":"first.service","load":"loaded","active":"active","sub":"running","description":""}},
        {{"unit":"fixture.service","load":"loaded","active":"failed","sub":"dead","description":"末项",{extra}}}
    ]"#)
}

#[track_caller]
fn accepted(text: &str) -> Value {
    let rows = json!(Service::parse_output(text, 0).unwrap());
    assert_eq!(json!(Service::parse_output_for_panel(text, 0).unwrap()), rows);
    rows
}

#[track_caller]
fn rejected(text: &str, code: i32) -> String {
    let error = Service::parse_output(text, code).err().expect("strict parser accepted output");
    let panel = Service::parse_output_for_panel(text, code).err().expect("panel accepted output");
    assert_eq!(error, panel);
    assert!(!error.contains("fixture") && !error.contains(".service") && !error.contains("末项"));
    error
}

#[test]
fn a_command_error_needs_a_complete_final_word_even_after_a_path() {
    let partial = r#"[{"description":"fixture systemctl: not found\"#;
    for phrase in ["systemctl: not found", "SYSTEMCTL: COMMAND NOT FOUND"] {
        for suffix in ["ry", "_2", "组", "３"] {
            let noise = format!("sh: /usr/bin/{phrase}{suffix}\r{partial}");
            assert_eq!(rejected(&noise, 1), rejected("", 1));
            assert_eq!(rejected(&format!("{noise}\rAccess denied"), 1), rejected("", 126));
            assert_eq!(rejected(&noise, 127), rejected("", 127));
            let real = format!("{phrase}{suffix} /bin/{phrase}.\nAccess denied");
            assert_eq!(rejected(&real, 1), rejected("", 127));
        }
    }
}

#[test]
fn diagnostic_fragments_do_not_override_a_later_complete_phrase() {
    let generic = rejected("", 1);
    for (category, phrases) in [
        ("没有权限", &["permission denied", "access denied", "not authorized",
                   "authentication is required", "operation not permitted"][..]),
        ("超时", &["timed out", "timeout"]),
        ("系统总线", &["not been booted with systemd", "not running systemd",
                       "failed to connect to bus", "failed to get d-bus connection",
                       "failed to connect to system scope bus"]),
        ("断开", &["connection reset", "connection closed", "broken pipe"]),
        ("JSON", &["unrecognized option", "unknown option", "unknown output", "invalid output"]),
    ] {
        for phrase in phrases {
            for adjacent in ["a", "_", "名", "２"] {
                let noise = format!("{adjacent}{phrase}\r\n{phrase}{adjacent}");
                assert_eq!(rejected(&noise, 1), generic, "{noise}");
                let real = format!("{noise}: ({}).", phrase.to_ascii_uppercase());
                assert!(rejected(&real, 1).contains(category), "{real}");
            }
        }
    }
    let noise = "Access denied2: timed outside\rFailed to connect to business\nbroken pipeline";
    assert_eq!(rejected(&format!("{noise}: Unknown option"), 1), rejected("Unknown option", 1));
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|u| format!(r"\u{u:04x}")).collect()
}

#[test]
fn reserved_ignorables_cannot_disguise_a_job_key_or_end_an_instance() {
    let key = snapshot(r#""job_id":0,"job!_id":1"#);
    let instance = snapshot(r#""job":0"#).replace("fixture.", "fixture@blue!.");
    let reserved = ['\u{2065}'].into_iter().chain('\u{fff0}'..='\u{fff8}')
        .chain(['\u{e0000}']).chain('\u{e0002}'..='\u{e001f}')
        .chain('\u{e0080}'..='\u{e00ff}').chain('\u{e01f0}'..='\u{e0fff}');
    assert_eq!(reserved.clone().count(), 3769);
    for c in reserved {
        rejected(&key.replace('!', &escaped(c)), 0);
        rejected(&instance.replace('!', &c.to_string()), 0);
    }
    for c in ['\u{e0100}', '\u{e01ef}'] {
        assert_eq!(accepted(&key.replace('!', &escaped(c)))[1]["active"], "failed");
    }
}

#[test]
fn distinct_full_names_survive_identical_shortened_descriptions() {
    let stem = "x".repeat(239) + "@文";
    let name = format!("{stem}\u{e0100}.service");
    assert_eq!(name.len(), 255);
    let prefix = "a".repeat(2041) + "\u{e01ef}";
    let exact = format!("{prefix}界");
    assert_eq!(exact.len(), 2048);
    let text = snapshot(r#""job_id":0"#)
        .replace("first.service", &name)
        .replace("fixture.service", &format!(r"{stem}\udb40\uddef.service"))
        .replace(r#""description":"""#, &format!(r#""description":"{exact}""#))
        .replace("末项", &exact);
    assert_eq!(accepted(&text)[1]["name"], format!("{stem}\u{e01ef}.service"));
    let long = text.replace("界", "界a");
    assert!(Service::parse_output(&long, 0).is_err());
    let rows = Service::parse_output_for_panel(&long, 0).unwrap();
    assert!(!rows[0].is_failed() && rows[1].is_failed());
    for row in &rows {
        assert_eq!(json!(row)["description"], format!("{prefix}…"));
    }
    for tail in [r"\udd00", r"\uddefa"] {
        let bad = long.replace(r"\uddef", tail);
        assert!(Service::parse_output_for_panel(&bad, 0).is_err());
    }
}

#[test]
fn a_numeric_looking_job_string_never_changes_the_job_id_type_or_range() {
    let digits = "9".repeat(2048);
    let fields = |job: &str, id: &str| snapshot(&format!(r#""job":{job},"job_id":{id}"#));
    let expected = accepted(&fields("0", "4294967295"));
    for value in ["-0", "-4294967295", "4294967297", "18446744073709551617", "1e-9999", &digits] {
        let quoted = format!(r#""{value}""#);
        assert_eq!(accepted(&fields(&quoted, "4294967295")), expected);
        rejected(&fields(&quoted, value), 0);
        rejected(&fields("0", &quoted), 0);
        rejected(&fields(value, "0"), 0);
    }
    rejected(&fields(&format!(r#""{digits}\u0030""#), "0"), 0);
}

#[test]
fn deepest_metadata_still_checks_duplicates_and_truncated_containers() {
    // serde_json allows 127 open containers including the list, service and leaf object.
    let nested = |n| snapshot(&format!(r#""vendor":{}{{"é":1,"e\u0301":2}}{}"#,
                                       "[".repeat(n), "]".repeat(n)));
    let full = nested(124);
    assert_eq!(accepted(&full)[1]["active"], "failed");
    rejected(&full.replace(r"e\u0301", r"\u00e9"), 0);
    rejected(&full.replacen("]]", "]", 1), 0);
    rejected(&nested(125), 0);
}

#[test]
fn empty_array_at_the_limits_cannot_hide_a_trailing_partial_value() {
    let limit = MAX_OUTPUT as usize;
    let lines = "\r\n\n\t\r".repeat(1365);
    let pad = format!("{lines}{}", " ".repeat(limit - lines.len() - 3));
    let empty = format!("{pad}[]\t");
    assert_eq!(empty.len(), limit);
    assert_eq!(accepted(&empty), json!([]));
    for tail in ["[][", "[]\"", "[]\0", "[\t,"] {
        assert!(rejected(&format!("{pad}{tail}"), 0).contains("JSON"));
    }
    assert!(rejected(&format!("{pad}   "), 0).contains("未返回"));
    assert!(rejected(&format!("{pad}[]["), 255).contains("断开"));
    assert!(rejected(&format!("{empty}["), 255).contains("256 KiB"));
    assert!(rejected(&empty.replacen("  ", "\r ", 1), 255).contains("4096 行"));
}

#[test]
fn the_last_state_is_checked_at_the_row_limit_even_when_it_looks_numeric() {
    let row = |i| format!(
        r#"{{"unit":"{i}.service","load":"loaded","active":"active","sub":"running","description":""}}"#
    );
    let first = (0..2047).map(row).collect::<Vec<_>>().join(",");
    let last = row(2047);
    let digits = "9".repeat(63);
    let token = format!(r"\u002d{digits}");
    for (field, state) in [("load", "loaded"), ("active", "active"), ("sub", "running")] {
        let changed = last.replace(&format!(r#":"{state}""#), &format!(r#":"{token}""#));
        let text = format!("[{first},{changed}]");
        let rows = accepted(&text);
        assert_eq!(rows[2047][field], format!("-{digits}"));
        rejected(&text.replace(&token, &format!(r"{token}\u0030")), 0);
        rejected(&text.replace(&token, &format!(r"{digits}\u001f")), 0);
    }
    let extra = row(2048).replace("running", &token);
    assert!(rejected(&format!("[{first},{last},{extra}]"), 0).contains("2048 项"));
}

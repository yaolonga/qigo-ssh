//! In-memory list-units responses. Keep number spellings and duplicate keys intact.
use ops_ssh::Service;
use serde_json::{json, Value};

fn snapshot(fields: &str) -> String {
    format!(r#"[
        {{"unit":"first.service","load":"loaded","active":"active","sub":"running","description":""}},
        {{"unit":"fixture@blue.service","load":"loaded","active":"failed","sub":"dead",
          "description":"末项",{fields}}}
    ]"#)
}

#[track_caller]
fn accepted(text: &str) -> Value {
    let strict = json!(Service::parse_output(text, 0).unwrap());
    assert_eq!(json!(Service::parse_output_for_panel(text, 0).unwrap()), strict);
    strict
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
fn lone_cr_and_crlf_share_the_line_budget_even_for_empty_output() {
    // One bare CR, one CRLF and one LF per group. No extra line after a terminator.
    let pad = " \r\r\n\n".repeat(1365);
    for end in ["", "\r", "\n", "\r\n"] {
        assert_eq!(accepted(&format!("{pad}[]{end}")), json!([]));
        assert!(rejected(&format!("{pad} \r[]{end}"), 0).contains("4096 行"));
    }
    assert!(rejected(&format!("{pad} \r"), 0).contains("未返回"));
    assert!(rejected(&format!("{pad} \r\t"), 0).contains("4096 行"));
    assert!(rejected(&format!("{pad}[\r"), 0).contains("JSON"));
    assert!(rejected(&format!("{pad}[\r]"), 0).contains("4096 行"));
}

#[test]
fn a_bare_return_ends_a_truncated_quote_but_an_escaped_return_does_not() {
    let partial = r#"[{"description":"fixture systemctl: not found\"#;
    for end in ["\r", "\r\n", "\n"] {
        assert_eq!(rejected(&format!("{partial}{end}Access denied"), 1), rejected("", 126));
        assert_eq!(rejected(&format!("timed{end} out"), 1), rejected("", 1));
    }
    assert_eq!(rejected(&format!("{partial}rAccess denied"), 1), rejected("", 1));
}

#[test]
fn other_commands_ending_in_systemctl_do_not_hide_a_permission_error() {
    for other in ["fixture-systemctl: not found", "sh: mySYSTEMCTL: command not found",
                  "组systemctl: not found", "/bin/xsystemctl: not found"] {
        assert_eq!(rejected(other, 1), rejected("", 1));
        let text = format!("{other}\nAccess denied\n\"systemctl: not found\"");
        assert_eq!(rejected(&text, 1), rejected("", 126));
        assert_eq!(rejected(&text, 127), rejected("", 127));
    }
    for diagnostic in ["SYSTEMCTL: NOT FOUND", "sh:1:systemctl: not found",
                       "sh:\tsystemctl: command not found", "env: /usr/bin/systemctl: not found",
                       "xsystemctl: not found systemctl: not found"] {
        assert_eq!(rejected(&format!("Access denied\r{diagnostic}"), 1), rejected("", 127));
    }
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|u| format!(r"\u{u:04x}")).collect()
}

#[test]
fn shorthand_controls_and_reserved_default_ignorables_reject_the_batch() {
    let templates = [
        snapshot(r#""job":0"#).replace("blue", "!"),
        snapshot(r#""job":0"#).replace("末项", "末!项"),
        snapshot(r#""job":"st!art""#),
        snapshot(r#""vend!or":0"#),
        snapshot(r#""vendor":[{"!":null}]"#),
        snapshot(r#""vendor":[{"key":["ok","!"]}]"#),
    ];
    let reserved = ['\u{2065}', '\u{fff0}', '\u{fff8}', '\u{e0000}', '\u{e0002}', '\u{e001f}',
                    '\u{e0080}', '\u{e00ff}', '\u{e01f0}', '\u{e0fff}'];
    for c in ('\u{1bca0}'..='\u{1bca3}').chain(reserved) {
        for spelling in [c.to_string(), escaped(c)] {
            for template in &templates {
                rejected(&template.replace('!', &spelling), 0);
            }
        }
    }
    let neighbors = "\u{1bc9f}\u{1bca4}字\u{e0100}字\u{e01ef}\u{e1000}";
    let rows = accepted(&templates[0].replace('!', neighbors));
    assert_eq!(rows[1]["name"], format!("fixture@{neighbors}.service"));
}

#[test]
fn the_panel_checks_every_c0_del_and_c1_even_past_the_cut() {
    let prefix = "x".repeat(2045);
    let template = snapshot(r#""job":null"#).replace("末项", &format!("{prefix}界!"));
    for c in ('\0'..='\x1f').chain('\x7f'..='\u{9f}').chain(['\u{1bca0}', '\u{e01f0}']) {
        for spelling in [c.to_string(), escaped(c)] {
            let output = template.replace('!', &spelling);
            assert!(Service::parse_output_for_panel(&output, 0).is_err(), "U+{:04X}", c as u32);
        }
    }
    let literal = template.replace('!', r"\\u0000\\ud82f\\udca0");
    let rows = Service::parse_output_for_panel(&literal, 0).unwrap();
    assert_eq!(json!(rows)[1]["description"], format!("{prefix}…"));
}

#[test]
fn a_closed_array_cannot_repair_an_incomplete_escape_in_a_job_or_key() {
    let pair = r"\ud83d\udef0";
    for fields in [r#""job":"!""#, r#""vendor":[{"!":true}]"#] {
        let template = snapshot(fields);
        let prefix = "界".repeat(681) + "a";
        let output = |tail: &str| template.replace('!', &format!("{prefix}{tail}"));
        assert_eq!(prefix.len() + '🛰'.len_utf8(), 2048);
        assert_eq!(accepted(&output(pair))[1]["active"], "failed");
        rejected(&output(&format!("{pair}a")), 0);
        for end in 1..pair.len() {
            rejected(&output(&pair[..end]), 0);
        }
    }
}

#[test]
fn escaped_quotes_slashes_and_backslashes_use_the_decoded_key_budget() {
    let key = r#"\"\/\\"#.repeat(682) + "é";
    let alias = r"\u0022\u002f\u005c".repeat(682) + r"\u00e9";
    let fields = format!(r#""{key}":0,"vendor":{{"{alias}":1}}"#);
    assert_eq!(accepted(&snapshot(&fields))[1]["name"], "fixture@blue.service");
    rejected(&snapshot(&format!(r#""{key}":0,"vendor":null,"{alias}":1"#)), 0);
    rejected(&snapshot(&format!(r#""{alias}a":0"#)), 0);
}

#[test]
fn discarded_name_fields_neither_merge_nor_disambiguate_units() {
    let text = snapshot(r#""name":"first.service","vendor":{"unit":"first.service"}"#);
    let rows = accepted(&text);
    assert_eq!(rows[0]["name"], "first.service");
    assert_eq!(rows[1]["name"], "fixture@blue.service");
    let duplicate = text.replace("fixture@blue", r"fir\u0073t")
        .replace(r#""name":"first.service""#, r#""name":"fixture.service""#);
    rejected(&duplicate, 0);
}

#[test]
fn large_signed_metadata_numbers_do_not_relax_job_limits_or_allow_infinity() {
    let vendor = r#""vendor":[{"job":-4294967296,"job_id":4294967296,"delta":-1e308},1e308]"#;
    let expected = accepted(&snapshot(vendor));
    for key in [r"jo\u0062", r"jo\u0062_id"] {
        let output = |n: &str| snapshot(&format!(r#""{key}":{n},{vendor}"#));
        assert_eq!(accepted(&output("4294967295")), expected);
        for token in ["4294967296", "-4294967296", "4294967295e+0", "4294967295e-",
                      "4294967295.", "4294967295e308"] {
            rejected(&output(token), 0);
        }
    }
    for value in ["1e309", "-1e309", "1e+", "-1e-"] {
        rejected(&snapshot(&vendor.replace("-1e308", value)), 0);
    }
}

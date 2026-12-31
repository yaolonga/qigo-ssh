//! In-memory list-units responses only. Keep escapes, repeated keys and numbers verbatim.
use ops_ssh::Service;
use serde_json::{json, Value};

fn snapshot(stem: &str, description: &str, fields: &str) -> String {
    format!(r#"[
        {{"unit":"first.service","load":"loaded","active":"active","sub":"running","description":""}},
        {{"unit":"{stem}.service","load":"loaded","active":"failed","sub":"dead",
          "description":"{description}",{fields}}}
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
    assert!(!error.contains("fixture") && !error.contains(".service"));
    error
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|u| format!(r"\u{u:04x}")).collect()
}

#[test]
fn khmer_and_hieroglyph_controls_in_decoded_fields_reject_the_last_row() {
    let templates = [
        snapshot("fixture@a!b", "", r#""job":0"#),
        snapshot("fixture", "a!b", r#""job":0"#),
        snapshot("fixture", "", r#""job":"st!art""#),
        snapshot("fixture", "", r#""vend!or":null"#),
        snapshot("fixture", "", r#""vendor":[{"k!ey":0}]"#),
        snapshot("fixture", "", r#""vendor":[{"key":[0,"v!"]}]"#),
    ];
    for c in ('\u{17b4}'..='\u{17b5}').chain('\u{13430}'..='\u{1343f}') {
        for encoded in [c.to_string(), escaped(c)] {
            for template in &templates {
                rejected(&template.replace('!', &encoded), 0);
            }
        }
    }
}

#[test]
fn panel_checks_the_hidden_tail_but_does_not_decode_literal_escapes_twice() {
    let prefix = "a".repeat(2045);
    let text = snapshot("fixture", &format!("{prefix}界!"), r#""job":null"#);
    for c in ['\u{17b4}', '\u{17b5}', '\u{13430}', '\u{1343f}'] {
        let output = text.replace('!', &escaped(c));
        assert!(Service::parse_output_for_panel(&output, 0).is_err());
    }
    let literal = r"\\u17b4\\ud80d\\udc30";
    let rows = Service::parse_output_for_panel(&text.replace('!', literal), 0).unwrap();
    assert_eq!(json!(rows)[1]["description"], format!("{prefix}…"));
    let neighbors = "\u{17b3}\u{17b6}\u{1342f}\u{13440}";
    let rows = accepted(&snapshot(neighbors, literal, r#""job":null"#));
    assert_eq!(rows[1]["name"], format!("{neighbors}.service"));
    assert_eq!(rows[1]["description"], r"\u17b4\ud80d\udc30");
}

#[test]
fn selectors_and_blank_glyphs_alone_cannot_supply_a_prefix_or_instance() {
    let selectors = ('\u{180b}'..='\u{180d}').chain(['\u{180f}'])
        .chain('\u{fe00}'..='\u{fe0f}').chain('\u{e0100}'..='\u{e01ef}');
    let blanks = ['\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{2800}'];
    for c in selectors.chain(blanks) {
        for stem in ["!", "!@blue", "fixture@!"] {
            rejected(&snapshot(&stem.replace('!', &escaped(c)), "", r#""job":0"#), 0);
        }
        let stem = format!("示{c}@例{c}");
        let rows = accepted(&snapshot(&stem, "", r#""job":0"#));
        assert_eq!(rows[1]["name"], format!("{stem}.service"));
    }
    let mixed = "\u{115f}\u{180f}\u{2800}\u{e0100}";
    rejected(&snapshot(&format!("fixture@{mixed}"), "", r#""job":0"#), 0);
    let rows = accepted(&snapshot("fixture@", mixed, r#""job":0"#));
    assert_eq!(rows[1]["description"], mixed);
}

#[test]
fn conflicting_diagnostics_cannot_override_specific_exit_codes() {
    let noise = "fixture systemctl: not found, access denied, timeout, failed to connect to bus";
    for (code, expected) in [(124, "超时"), (126, "权限"), (127, "找不到"), (255, "断开")] {
        let error = rejected(noise, code);
        assert!(error.contains(expected));
        assert_eq!(error, rejected("[]", code));
    }
}

#[test]
fn failed_commands_ignore_diagnostic_words_in_complete_and_truncated_json() {
    let generic = rejected("", 1);
    let data = snapshot("timeout", r#"\"systemctl: not found\""#,
        r#""job":"access denied","vendor":[
            {"failed to connect to bus":"unknown output"},
            "connection closed"]"#);
    assert_eq!(accepted(&data)[1]["name"], "timeout.service");
    for text in [&data[..], &data[..data.find("closed").unwrap() + "closed".len()]] {
        assert_eq!(rejected(text, 1), generic);
        assert_eq!(rejected(&format!("\u{feff}{text}"), -1), generic);
        assert!(rejected(&format!("TiMeD OuT{text}"), 1).contains("超时"));
        assert!(rejected(&format!("{text}\nFailed to connect to bus"), 1).contains("系统总线"));
    }
    assert!(rejected(&format!("{data}Broken pipe"), 1).contains("断开"));
    assert!(rejected("[\"timeout\\\nAccess denied", 1).contains("权限"));
    assert_eq!(rejected(r#"time"fixture"out"#, 1), generic);
    assert_eq!(rejected("permission \ndenied", 1), generic);
}

#[test]
fn empty_truncated_and_blank_responses_at_both_limits_stay_distinct() {
    let limit = ops_ssh::ops_core::MAX_OUTPUT as usize;
    let spaces = " ".repeat(limit - 4095 * 2 - 2);
    let pad = "\r\n".repeat(4095) + &spaces;
    let empty = format!("{pad}[]");
    assert_eq!((empty.len(), empty.lines().count()), (limit, 4096));
    assert_eq!(accepted(&empty), json!([]));
    assert!(rejected(&format!("{pad}\t "), 0).contains("未返回"));
    assert!(rejected(&format!("{pad}[\t"), 0).contains("JSON"));
    assert!(rejected(&format!("{empty}\n"), 0).contains("256 KiB"));
    assert!(rejected(&empty.replacen(' ', "\n", 1), 0).contains("4096 行"));
    assert!(rejected(&empty, 255).contains("断开"));
}

#[test]
fn full_length_instance_names_preserve_selectors_and_compare_decoded_escapes() {
    let stem = format!(r"{}@机\x2d{}", "x".repeat(235), '\u{e0100}');
    let name = format!("{stem}.service");
    assert_eq!(name.len(), 255);
    let raw = stem.replace('\\', r"\\");
    let escaped_stem = raw.replace(r"\\", r"\u005c").replace('\u{e0100}', &escaped('\u{e0100}'));
    let text = snapshot(&escaped_stem, "", r#""job":0"#);
    assert_eq!(accepted(&text)[1]["name"], name);
    rejected(&snapshot(&format!("a{escaped_stem}"), "", r#""job":0"#), 0);
    rejected(&text.replace("first.service", &format!("{raw}.service")), 0);
    let distinct = text.replace("first.service", &format!("{raw}.service").replace(r"\\x2d", "-"));
    assert_eq!(accepted(&distinct)[1]["name"], name);
}

#[test]
fn a_maximum_length_metadata_key_cannot_be_repeated_with_different_escapes() {
    let key = "界".repeat(681) + "a🛰";
    assert_eq!(key.len(), 2048);
    let alias = key.replace('🛰', &escaped('🛰'));
    let fields = format!(r#""vendor":[{{"{key}":null}},{{"{alias}":null}}]"#);
    assert_eq!(accepted(&snapshot("fixture", "", &fields))[1]["name"], "fixture.service");
    rejected(&snapshot("fixture", "", &fields.replace("},{", ",")), 0);
    rejected(&snapshot("fixture", "", &fields.replace(&alias, &format!("{alias}a"))), 0);
}

#[test]
fn both_job_columns_are_checked_after_an_oversized_description() {
    let description = "界".repeat(683);
    let vendor = r#""vendor":[{"job_id":-2147483648,"job":4294967296}]"#;
    for (key, other) in [(r"\u006aob", "job_id"), (r"job\u005fid", "job")] {
        let output = |value: &str| {
            let fields = format!(r#""{other}":0,{vendor},"{key}":{value}"#);
            snapshot("fixture", &description, &fields)
        };
        let rows = Service::parse_output_for_panel(&output("4294967295"), 0).unwrap();
        assert!(rows[1].is_failed());
        assert_eq!(json!(rows)[1]["description"], "界".repeat(681) + "…");
        for token in ["-2147483648", "-4294967296", "4294967296", "18446744073709551615",
                      "42949672950e-1", "-0e-999", "+0", "0x10", "１２", &"9".repeat(65536)] {
            rejected(&output(token), 0);
        }
        let valid = output("4294967295");
        let start = valid.rfind("4294967295").unwrap();
        for end in start..valid.len() {
            assert!(Service::parse_output_for_panel(&valid[..end], 0).is_err());
        }
    }
}

#[test]
fn repeated_job_numbers_do_not_merge_units_or_change_the_row_budget() {
    let row = |i| format!(
        r#"{{"unit":"{i}.service","load":"loaded","active":"active","sub":"running","description":"","job":4294967295,"job_id":0}}"#
    );
    let body = (0..2048).map(row).collect::<Vec<_>>().join(",");
    let rows = accepted(&format!("[{body}]"));
    assert_eq!(rows.as_array().unwrap().len(), 2048);
    assert_eq!(rows[2047]["name"], "2047.service");
    let extra = format!("[{body},{}]", row(2048));
    assert!(extra.len() < ops_ssh::ops_core::MAX_OUTPUT as usize);
    assert!(rejected(&extra, 0).contains("2048 项"));
}

//! Synthetic systemctl responses only. No SSH session or local command.
use ops_ssh::Service;
use serde_json::{json, Value};

fn row(name: &str, active: &str, sub: &str, description: &str) -> Value {
    json!({
        "unit": name, "load": "loaded", "active": active,
        "sub": sub, "description": description
    })
}

fn snapshot(second: Value) -> String {
    json!([row("first.service", "active", "running", ""), second]).to_string()
}

fn reject(output: &str) {
    let error = Service::parse_output_for_panel(output, 0).err().expect("invalid panel snapshot");
    assert!(!error.contains("fixture") && !error.contains(".service"), "{error}");
    assert_eq!(Service::parse_output(output, 0).unwrap_err(), error);
}

#[test]
fn templates_and_literal_systemd_escapes_remain_distinct() {
    let names = [
        "sync.v2:qa_1-a@.service",
        "sync.v2:qa_1-a@rack:07.service",
        "sync.v2:qa_1-a@rack-07.service",
        r"sync.v2:qa_1-a@rack\x2d07.service",
        r"sync.v2:qa_1-a@rack\x2f07.service",
        "同步@🛰.service",
    ];
    let rows = names.map(|name| row(name, "active", "running", ""));
    let output = json!(rows).to_string()
        .replace('@', r"\u0040")
        .replace('🛰', r"\ud83d\udef0");
    let units = json!(Service::parse_output_for_panel(&output, 0).unwrap());
    let decoded: Vec<_> = units.as_array().unwrap().iter()
        .map(|unit| unit["name"].as_str().unwrap()).collect();
    assert_eq!(decoded, names);
}

#[test]
fn template_prefix_and_instance_both_check_decoded_punctuation() {
    for symbol in ['/', '*', '?', '[', ']', '%', '$', '|', '\'', '"', '+', '='] {
        for name in ["fixture!@.service", "fixture@zone!1.service"] {
            let text = snapshot(row(name, "active", "running", ""));
            reject(&text.replace('!', &format!(r"\u{:04x}", symbol as u32)));
        }
    }
}

#[test]
fn invisible_instances_cannot_masquerade_as_templates() {
    for code in [0x00ad, 0x180e, 0x2061, 0x2062, 0x2063, 0x2064,
                 0x206a, 0x206b, 0x206c, 0x206d, 0x206e, 0x206f, 0xfff9, 0xfffa, 0xfffb] {
        let text = snapshot(row("fixture@!.service", "active", "running", ""));
        reject(&text.replace('!', &char::from_u32(code).unwrap().to_string()));
        reject(&text.replace('!', &format!(r"\u{code:04x}")));
    }
}

#[test]
fn unknown_active_and_sub_are_independent_even_with_familiar_counterparts() {
    let states = [
        ("retry-v3", "running"), ("active", "paused-v2"),
        ("reloading", "failed-later"), ("failed-v2", "failed"),
    ];
    for (active, sub) in states {
        let output = snapshot(row("fixture.service", active, sub, "")).replace('-', r"\u002d");
        let units = json!(Service::parse_output_for_panel(&output, 0).unwrap());
        assert_eq!(units[1]["active"], active);
        assert_eq!(units[1]["sub"], sub);
    }
}

#[test]
fn only_exact_active_failed_counts_as_a_failed_service() {
    for (load, active, sub, failed) in [
        ("error", "failed", "running", true),
        ("loaded", "failed", "future-v2", true),
        ("failed", "active", "failed", false),
        ("masked", "inactive", "failed", false),
        ("loaded", "failed-later", "failed", false),
        ("loaded", "not-failed", "dead", false),
    ] {
        let mut unit = row("failed@fixture.service", active, sub, "failed");
        unit["load"] = json!(load);
        unit["failed"] = json!(!failed);
        let output = snapshot(unit).replace("failed", r"f\u0061iled");
        let units = Service::parse_output_for_panel(&output, 0).unwrap();
        assert!(!units[0].is_failed());
        assert_eq!(units[1].is_failed(), failed, "{load}/{active}/{sub}");
        assert_eq!(json!(units[1]), json!({
            "name": "failed@fixture.service", "load": load, "active": active,
            "sub": sub, "description": "failed"
        }));
    }
}

#[test]
fn empty_diagnostics_still_respect_the_command_exit_status() {
    assert!(Service::parse_output_for_panel("[]", 0).unwrap().is_empty());
    for text in ["", "\r\n\t ", "[]"] {
        for (code, category) in [
            (1, "状态失败"), (124, "超时"), (126, "权限"), (127, "找不到"), (255, "断开"),
        ] {
            let error = Service::parse_output_for_panel(text, code).unwrap_err();
            assert!(error.contains(category), "{code}: {error}");
        }
    }
}

#[test]
fn invisible_output_and_empty_json_strings_never_clear_a_snapshot() {
    for text in ["\u{feff}", "\u{200b}", "\u{feff}[]", "[]\0", r#""""#, r#"[""]"#] {
        reject(text);
    }
    let blank = " ".repeat(ops_ssh::ops_core::MAX_OUTPUT as usize);
    assert!(Service::parse_output_for_panel(&blank, 0).unwrap_err().contains("未返回"));
}

#[test]
fn panel_only_shortens_overlong_decoded_descriptions() {
    let exact = " ".to_owned() + &"界".repeat(681) + "🛰";
    assert_eq!(exact.len(), 2048);
    let output = snapshot(row("fixture@.service", "failed", "dead", &exact))
        .replace('界', r"\u754c").replace('🛰', r"\ud83d\udef0");
    let units = Service::parse_output_for_panel(&output, 0).unwrap();
    assert_eq!(json!(units[1])["description"], exact);

    let longer = output.replace(r"\udef0", r"\udef0 ");
    assert!(Service::parse_output(&longer, 0).is_err());
    let units = Service::parse_output_for_panel(&longer, 0).unwrap();
    assert!(units[1].is_failed());
    assert_eq!(json!(units[1])["description"], format!(" {}…", "界".repeat(681)));
}

#[test]
fn ellipsis_fits_even_when_the_cut_would_split_a_scalar() {
    for symbol in ['a', 'é', '界', '🛰'] {
        for offset in 0..symbol.len_utf8() {
            let prefix = "x".repeat(2045 - offset);
            let text = format!("{prefix}{symbol}tail");
            let output = snapshot(row("fixture.service", "active", "exited", &text));
            let units = Service::parse_output_for_panel(&output, 0).unwrap();
            assert_eq!(json!(units[1])["description"], format!("{prefix}…"));
        }
    }
}

#[test]
fn a_shortened_description_cannot_bypass_the_response_limit() {
    let limit = ops_ssh::ops_core::MAX_OUTPUT as usize;
    let text = snapshot(row("fixture.service", "failed", "dead", ""));
    let output = snapshot(row("fixture.service", "failed", "dead", &"a".repeat(limit - text.len())));
    assert_eq!(output.len(), limit);
    let units = Service::parse_output_for_panel(&output, 0).unwrap();
    assert_eq!(units.len(), 2);
    assert_eq!(json!(units[1])["description"], "a".repeat(2045) + "…");
    let error = Service::parse_output_for_panel(&(output + " "), 0).unwrap_err();
    assert!(error.contains("256 KiB"));
}

#[test]
fn discarded_tail_must_still_be_complete_safe_json_text() {
    let text = "x".repeat(2049) + "!";
    let output = snapshot(row("fixture.service", "failed", "dead", &text));
    for tail in [r"\u0000", r"\u202e", r"\u00ad", r"\u2064", r"\ufffb", r"\udef0"] {
        reject(&output.replace('!', tail));
    }
    let pair = r"\ud83d\udef0";
    for end in 1..pair.len() {
        reject(&output.replace('!', &pair[..end]));
    }
    let complete = output.replace('!', pair);
    assert!(Service::parse_output_for_panel(&complete, 0).is_ok());
    reject(&complete[..complete.len() - 1]);
}

#[test]
fn long_descriptions_do_not_relax_checks_on_other_fields_or_later_rows() {
    let mut unit = row("fixture.service", "failed", "dead", &"x".repeat(4096));
    for vendor in [json!("x".repeat(2049)), json!({"bad\u{2061}key":0}), json!(["\u{180e}"])] {
        unit["vendor"] = vendor;
        reject(&snapshot(unit.clone()));
    }
    unit["vendor"] = json!("ok");
    let output = snapshot(unit.clone());
    reject(&output.replace(r#""vendor":"ok""#, r#""descr\u0069ption":"other""#));
    for later in [
        row("fixture.service", "active", "running", ""),
        row("other.service", "active", "bad state", ""),
    ] {
        reject(&json!([unit, later]).to_string());
    }
}

//! Invented list-units responses only. Never invoke systemctl or open an SSH channel.
use ops_ssh::Service;
use serde_json::{json, Value};

fn row(name: &str) -> Value {
    json!({
        "unit": name, "load": "loaded", "active": "active",
        "sub": "running", "description": "fixture text"
    })
}

fn decoded(output: &str) -> Value {
    json!(Service::parse_output(output, 0).unwrap())
}

fn reject(output: &str) {
    let error = Service::parse_output(output, 0).err().expect("invalid snapshot was accepted");
    assert!(!error.contains(".service") && !error.contains("fixture"), "{error}");
}

fn reject_second(bad: Value) {
    reject(&json!([row("first.service"), bad]).to_string());
}

// Inject the raw members before deserialization so duplicate keys survive.
fn with_extra_fields(fields: &str) -> String {
    let second = row("second.service").to_string();
    let extra = second.replacen('{', &format!("{{{fields},"), 1);
    format!("[{},{}]", row("first.service"), extra)
}

#[test]
fn only_a_successful_empty_array_means_no_units() {
    for output in ["[]", " [\r\n\t] \n"] {
        assert_eq!(decoded(output), json!([]));
        assert!(Service::parse_output(output, 1).is_err());
    }
    for output in ["", "\n", " \t\r\n", "\u{3000}", "null", "{}", "0 units listed.", "[]\n[]"] {
        reject(output);
    }
}

#[test]
fn exit_status_controls_diagnostics_without_echoing_them() {
    let mut unit = row("demo.service");
    unit["description"] = json!("permission denied, timeout, connection reset");
    let output = json!([unit]).to_string();
    assert_eq!(decoded(&output)[0]["description"], unit["description"]);
    for (code, text, expected) in [
        (1, "Access denied", "权限"), (124, "", "超时"), (127, "", "找不到"),
        (255, "", "断开"), (1, "Failed to connect to bus", "系统总线"),
    ] {
        let error = Service::parse_output(&format!("{text} fixture.service"), code).unwrap_err();
        assert!(error.contains(expected) && !error.contains("fixture"), "{error}");
    }
    assert!(Service::parse_output(&output, 1).is_err());
}

#[test]
fn unknown_states_stay_distinct_from_failed_inactive_and_exited() {
    let states = [
        ("future-load2", "resuming-v2", "new-phase"),
        ("not-found", "failed", "failed"),
        ("masked", "inactive", "dead"),
        ("loaded", "active", "exited"),
        ("loaded", "active", "running"),
    ];
    let input: Vec<_> = states.iter().enumerate().map(|(i, (load, active, sub))| {
        json!({"unit":format!("{i}.service"), "load":load, "active":active, "sub":sub, "description":""})
    }).collect();
    let output = decoded(&json!(input).to_string());
    for (i, (load, active, sub)) in states.iter().enumerate() {
        assert_eq!(output[i], json!({
            "name":format!("{i}.service"), "load":load, "active":active, "sub":sub, "description":""
        }));
    }
}

#[test]
fn instances_unicode_and_description_spacing_survive_projection() {
    let description = "  构建  worker  e\u{301} 🛠  \"quoted\"  ";
    for name in [
        "worker@blue.service", "worker@.service", "同步@北京.service",
        "café.service", "cafe\u{301}.service", r"sync@\xe5\x8c\x97.service",
    ] {
        let mut unit = row(name);
        unit["description"] = json!(description);
        unit["job"] = json!(42);
        unit["vendor"] = json!({"extra":[true, null, "ignored"]});
        assert_eq!(decoded(&json!([unit]).to_string()), json!([{
            "name":name, "load":"loaded", "active":"active", "sub":"running", "description":description
        }]));
    }
}

#[test]
fn unit_and_state_syntax_still_rejects_malformed_fields() {
    for name in [
        "", ".service", "@.service", "@blue.service", "demo.socket", "name .service",
        "a/b.service", "a;echo.service",
        "a\u{a0}b.service", "a\u{3000}b.service", "name.service ",
    ] {
        reject_second(row(name));
    }
    for key in ["load", "active", "sub"] {
        for bad in ["", "active ", "not loaded", "RUNNING", "bad_value", "未知", "active/failed"] {
            let mut unit = row("second.service");
            unit[key] = json!(bad);
            reject_second(unit);
        }
    }
}

#[test]
fn duplicate_detection_uses_exact_decoded_names_across_intervening_units() {
    let output = json!([
        row("demo@a.service"), row("demo@b.service"), row("Demo@a.service")
    ]).to_string();
    assert_eq!(decoded(&output).as_array().unwrap().len(), 3);
    reject(&output.replace("Demo@a", r"demo\u0040a"));
    let mut duplicate = row("demo@a.service");
    duplicate["active"] = json!("failed");
    reject(&json!([row("demo@a.service"), row("other.service"), duplicate]).to_string());
    let unicode = json!([row("同步@北.service"), row("同步@南.service")]).to_string();
    assert_eq!(decoded(&unicode).as_array().unwrap().len(), 2);
    reject(&unicode.replace('南', r"\u5317"));
}

#[test]
fn each_required_key_must_appear_once_with_a_string_value() {
    for key in ["unit", "load", "active", "sub", "description"] {
        let mut unit = row("second.service");
        unit.as_object_mut().unwrap().remove(key);
        reject_second(unit.clone());
        for wrong in [Value::Null, json!(7), json!(true), json!([]), json!({})] {
            unit[key] = wrong;
            reject_second(unit.clone());
        }
        reject(&with_extra_fields(&format!(r#""{key}":"extra""#)));
    }
    reject_second(json!(["second.service", "loaded", "active", "running", "fixture"]));
}

#[test]
fn truncation_at_any_character_and_mixed_output_reject_the_batch() {
    let text = serde_json::to_string_pretty(&json!([row("first.service"), row("同步@末.service")])).unwrap();
    assert_eq!(decoded(&text).as_array().unwrap().len(), 2);
    for (end, _) in text.char_indices() {
        reject(&text[..end]);
    }
    reject(&format!("warning: fixture\n{text}"));
    reject(&format!("{text}\nwarning: fixture"));
    reject("first.service loaded active running fixture\n");
}

#[test]
fn decoded_controls_and_invisible_separators_reject_the_entire_snapshot() {
    for c in [
        '\0', '\t', '\r', '\n', '\x1b', '\x7f', '\u{85}', '\u{61c}',
        '\u{200b}', '\u{200c}', '\u{200d}', '\u{200e}', '\u{200f}',
        '\u{2028}', '\u{2029}', '\u{202e}', '\u{2060}', '\u{2066}', '\u{2069}', '\u{feff}',
    ] {
        for key in ["unit", "description", "load", "active", "sub"] {
            let mut unit = row("second.service");
            unit[key] = json!(if key == "unit" { "a!b.service" } else { "a!b" });
            let text = json!([row("first.service"), unit]).to_string();
            reject(&text.replace('!', &c.to_string()));
            reject(&text.replace('!', &format!(r"\u{:04x}", c as u32)));
        }
    }
}

#[test]
fn utf8_field_limits_apply_after_json_decoding() {
    for (key, prefix, suffix) in [
        ("unit", "界".repeat(82) + "a", ".service"),
        ("description", "界".repeat(682) + "ab", ""),
        ("load", "a".repeat(64), ""), ("active", "b".repeat(64), ""), ("sub", "c".repeat(64), ""),
    ] {
        let mut unit = row("second.service");
        let exact = format!("{prefix}{suffix}");
        unit[key] = json!(exact);
        let text = json!([unit]).to_string().replace('界', r"\u754c");
        let field = if key == "unit" { "name" } else { key };
        assert_eq!(decoded(&text)[0][field], exact);
        unit[key] = json!(format!("{prefix}a{suffix}"));
        reject_second(unit);
    }
}

#[test]
fn discarded_metadata_cannot_hide_controls_or_oversized_text() {
    let mut unit = row("second.service");
    let expected = decoded(&json!([unit]).to_string());
    unit["vendor"] = json!([0, -1, 1.5, false, null, "x".repeat(2048)]);
    assert_eq!(decoded(&json!([unit]).to_string()), expected);
    for extra in [
        json!({"details":["ok", "bad\u{202e}"]}), json!({"bad\u{200b}key":0}),
        json!("x".repeat(2049)),
    ] {
        let mut unit = row("second.service");
        unit["vendor"] = extra;
        reject_second(unit);
    }
}

#[test]
fn duplicate_decoded_keys_are_invalid_even_in_discarded_objects() {
    assert_eq!(decoded(&with_extra_fields(r#""job":1"#)).as_array().unwrap().len(), 2);
    for fields in [
        r#""act\u0069ve":"failed""#,
        r#""job":1,"j\u006fb":2"#,
        r#""vendor":[{"key":1,"k\u0065y":2}]"#,
    ] {
        reject(&with_extra_fields(fields));
    }
}

#[test]
fn compact_arrays_share_the_byte_budget_with_multiline_output() {
    let rows: Vec<_> = (0..=2048).map(|i| row(&format!("{i}.service"))).collect();
    let mut line = json!(&rows[..2048]).to_string();
    let limit = ops_ssh::ops_core::MAX_OUTPUT as usize;
    line.push_str(&" ".repeat(limit - line.len()));
    assert_eq!(decoded(&line).as_array().unwrap().len(), 2048);
    reject(&(line + " "));
    let too_many = json!(rows).to_string();
    assert!(too_many.len() < limit);
    reject(&too_many);
    let exact = "\n".repeat(4095) + "[]\n";
    assert_eq!(decoded(&exact), json!([]));
    reject(&(exact + "\n"));
}

//! Synthetic list-units output only. Keep duplicate keys and number tokens intact.
use ops_ssh::Service;
use serde_json::{json, Value};

fn snapshot(fields: &str) -> String {
    format!(r#"[
        {{"unit":"first.service","load":"loaded","active":"active","sub":"running","description":""}},
        {{"unit":"fixture.service","load":"loaded","active":"failed","sub":"dead","description":"末项",{fields}}}
    ]"#)
}

#[track_caller]
fn accepted(text: &str) -> Value {
    let strict = json!(Service::parse_output(text, 0).unwrap());
    assert_eq!(json!(Service::parse_output_for_panel(text, 0).unwrap()), strict);
    strict
}

#[track_caller]
fn reject(text: &str) {
    for parse in [Service::parse_output, Service::parse_output_for_panel] {
        let error = parse(text, 0).err().expect("accepted malformed snapshot");
        assert!(!error.contains("fixture") && !error.contains(".service") && !error.contains("末项"));
    }
}

#[test]
fn job_numbers_are_unsigned_without_rounding_or_coercion() {
    for key in ["job", r"j\u006fb_id"] {
        for number in ["0", "4294967295"] {
            let result = accepted(&snapshot(&format!(r#""{key}":{number}"#)));
            assert_eq!(result[1], json!({
                "name":"fixture.service", "load":"loaded", "active":"failed",
                "sub":"dead", "description":"末项"
            }));
        }
        for token in [
            "-1", "-0", "4294967296", "18446744073709551616", "-9223372036854775809",
            "0.5", "1.0", "1e0", "1e-999", "1e999", "4294967295.0000000001",
            "true", "[]", "{}", &"9".repeat(800),
        ] {
            reject(&snapshot(&format!(r#""{key}":{token}"#)));
        }
    }
    for token in [r#""42""#, "null"] {
        reject(&snapshot(&format!(r#""job_id":{token}"#)));
    }
}

#[test]
fn job_text_and_null_stay_compatible_and_vendor_numbers_are_independent() {
    let vendor = r#""vendor":{"job":-1,"job_id":-2,"delta":-0.25,"count":18446744073709551615}"#;
    let expected = accepted(&snapshot(vendor));
    for value in [r#""start""#, r#""reload-or-start""#, "null"] {
        let fields = format!(r#"{vendor},"job":{value}"#);
        assert_eq!(accepted(&snapshot(&fields)), expected);
    }
    reject(&snapshot(r#""job":"st\u0000art""#));
    reject(&snapshot(r#""vendor":{"delta":-1e999}"#));
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|u| format!(r"\u{u:04x}")).collect()
}

#[test]
fn invisible_instances_and_metadata_are_rejected_in_both_encodings() {
    let templates = [
        snapshot(r#""job":0"#).replace("fixture.service", "fixture@!.service"),
        snapshot(r#""job":0"#).replace("末项", "末!项"),
        snapshot(r#""job":"st!art""#),
        snapshot(r#""vend!or":0"#),
        snapshot(r#""vendor":[{"k!ey":0}]"#),
        snapshot(r#""vendor":[{"key":["ok","v!"]}]"#),
    ];
    let controls = ['\u{034f}', '\u{e0001}'].into_iter()
        .chain('\u{1d173}'..='\u{1d17a}').chain('\u{e0020}'..='\u{e007f}');
    for c in controls {
        for encoded in [c.to_string(), escaped(c)] {
            for template in &templates {
                reject(&template.replace('!', &encoded));
            }
        }
    }
}

#[test]
fn hidden_controls_beyond_the_ellipsis_still_invalidate_the_panel() {
    let template = snapshot(r#""job":0"#).replace("末项", &("a".repeat(2049) + "!"));
    assert!(Service::parse_output_for_panel(&template, 0).is_ok());
    for c in ['\u{034f}', '\u{1d17a}', '\u{e0001}', '\u{e007f}'] {
        let text = template.replace('!', &escaped(c));
        assert!(Service::parse_output_for_panel(&text, 0).is_err());
    }
}

#[test]
fn supplementary_characters_and_distinct_unicode_spellings_survive() {
    let text = snapshot(r#""vendor":{"é":1,"e\u0301":2}"#)
        .replace("first.service", "café.service")
        .replace("fixture.service", r"cafe\u0301.service")
        .replace("末项", &format!("𠀀{}{}{}", escaped('\u{e0100}'), '\u{1d172}', '\u{1d17b}'));
    let rows = accepted(&text);
    assert_eq!(rows[0]["name"], "café.service");
    assert_eq!(rows[1]["name"], "cafe\u{301}.service");
    assert_eq!(rows[1]["description"], "𠀀\u{e0100}\u{1d172}\u{1d17b}");
}

#[test]
fn partial_metadata_numbers_and_escapes_never_return_the_first_row() {
    let text = snapshot(r#""vendor":[-1.2e-3,{"\ud83d\udef0":"末\"项"}],"job_id":4294967295"#);
    assert_eq!(accepted(&text).as_array().unwrap().len(), 2);
    let start = text.find("-1.2").unwrap();
    for (offset, _) in text[start..].char_indices() {
        reject(&text[..start + offset]);
    }
    for token in [
        "-", "01", "-1.", "1e", "1e+", "NaN", "Infinity", r#""\u12""#, r#""\x20""#,
        r#""\ud83d\ud83d""#, r#"{"\udef0":0}"#, r#"{"\ud83d\u0041":0}"#,
    ] {
        reject(&snapshot(&format!(r#""vendor":[1,{token}]"#)));
    }
}

#[test]
fn extreme_exit_codes_and_incomplete_empty_responses_never_mean_success() {
    let empty = "[\r\n".to_owned() + &"\r\n".repeat(4094) + "]\r\n";
    assert_eq!(accepted(&empty), json!([]));
    reject(&(empty + "\r\n"));
    let valid = snapshot(r#""job":0"#);
    for text in [
        "[\r\n", "\r\n]", "[]\r\n[", "[]\r\nnull", "\u{85}[]", "[]\u{2028}", "[]\u{e0001}",
    ] {
        reject(text);
    }
    for code in [i32::MIN, -256, -1, 256, i32::MAX] {
        for output in ["", "\r\n\t", "[]", &valid] {
            for parse in [Service::parse_output, Service::parse_output_for_panel] {
                let error = parse(output, code).unwrap_err();
                assert!(error.contains("状态失败") && !error.contains("fixture"));
            }
        }
    }
    assert_eq!(accepted(&valid).as_array().unwrap().len(), 2);
}

#[test]
fn decoded_job_text_and_nested_keys_and_values_share_the_byte_limit() {
    let exact = escaped('🛰').repeat(512);
    for fields in [
        r#""job":"!""#, r#""!":0"#, r#""vendor":[{"!":0}]"#, r#""vendor":[{"key":"!"}]"#,
    ] {
        let template = snapshot(fields);
        assert_eq!(accepted(&template.replace('!', &exact)).as_array().unwrap().len(), 2);
        reject(&template.replace('!', &format!(r"{exact}\u0061")));
    }
}

#[test]
fn duplicate_decoded_keys_are_local_to_each_object_including_null_jobs() {
    let separate = snapshot(r#""job":null,"vendor":[{"🛰":0},{"\ud83d\udef0":1}]"#);
    assert!(accepted(&separate)[1].get("job").is_none());
    for fields in [
        r#""job":null,"j\u006fb":"start""#,
        r#""job_id":0,"\u006aob_id":4294967295"#,
        r#""vendor":[{"🛰":0,"other":1,"\ud83d\udef0":2}]"#,
        r#""🛰":null,"\ud83d\udef0":null"#,
    ] {
        reject(&snapshot(fields));
    }
}

#[test]
fn escaped_names_and_states_are_checked_after_decoding_even_on_the_last_row() {
    let name = "a".repeat(243) + &escaped('🛰') + ".service";
    let text = snapshot(r#""job":0"#).replace("fixture.service", &name);
    assert_eq!(accepted(&text)[1]["name"].as_str().unwrap().len(), 255);
    reject(&text.replace(&name, &format!("b{name}")));
    let (before, last) = text.split_at(text.find(&name).unwrap());
    for (key, state) in [("load", "loaded"), ("active", "failed"), ("sub", "dead")] {
        let changed = |n| before.to_owned() + &last.replace(state, &r"\u0078".repeat(n));
        assert_eq!(accepted(&changed(64))[1][key], "x".repeat(64));
        reject(&changed(65));
    }
}

#[test]
fn a_full_crlf_snapshot_still_checks_the_last_unit_for_a_decoded_duplicate() {
    let row = |name: &str| format!(
        r#"{{"unit":"{name}.service","load":"loaded","active":"active","sub":"running","description":""}}"#
    );
    let mut rows: Vec<_> = (0..2048).map(|i| row(&i.to_string())).collect();
    rows[0] = row("demo@🛰");
    rows[2047] = row("demo@末");
    let text = format!("[\r\n{}]\r\n", rows.join(",\r\n\r\n"));
    let limit = ops_ssh::ops_core::MAX_OUTPUT as usize;
    let full = " ".repeat(limit - text.len()) + &text;
    assert_eq!((full.len(), full.lines().count()), (limit, 4096));
    let units = accepted(&full);
    assert_eq!(units.as_array().unwrap().len(), 2048);
    assert_eq!(units[2047]["name"], "demo@末.service");
    reject(&(" ".to_owned() + &full));
    reject(&format!("\r\n{text}"));
    reject(&text.replacen('[', &format!("[{},", row("extra")), 1));
    reject(&text.replace("demo@末", r"demo\u0040\ud83d\udef0"));
}

//! Synthetic list-units responses only. Preserve raw escapes and duplicate keys.
use ops_ssh::{ops_core::MAX_OUTPUT, Service};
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
    let rows = json!(Service::parse_output(text, 0).unwrap());
    assert_eq!(json!(Service::parse_output_for_panel(text, 0).unwrap()), rows);
    rows
}

#[track_caller]
fn rejected(text: &str) -> String {
    let error = Service::parse_output(text, 0).err().expect("strict parser accepted output");
    let panel = Service::parse_output_for_panel(text, 0).err().expect("panel accepted output");
    assert_eq!(error, panel);
    assert!(!error.contains("fixture") && !error.contains(".service") && !error.contains("末项"));
    error
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|u| format!(r"\u{u:04x}")).collect()
}

#[test]
fn noncharacters_are_rejected_in_display_and_discarded_fields() {
    let templates = [
        snapshot(r#""job":0"#).replace("fixture", "fixture!"),
        snapshot(r#""job":0"#).replace("blue", "!"),
        snapshot(r#""job":0"#).replace("末项", "末!项"),
        snapshot(r#""job":"st!art""#),
        snapshot(r#""job!_id":0"#),
        snapshot(r#""vendor":[{"!":null}]"#),
        snapshot(r#""vendor":[{"key":["ok","!"]}]"#),
    ];
    let noncharacters = ('\u{fdd0}'..='\u{fdef}').chain((0..=16).flat_map(|plane| {
        [0xfffe, 0xffff].map(|low| char::from_u32((plane << 16) | low).unwrap())
    }));
    assert_eq!(noncharacters.clone().count(), 66);
    for c in noncharacters {
        for spelling in [c.to_string(), escaped(c)] {
            for template in &templates {
                rejected(&template.replace('!', &spelling));
            }
        }
    }
}

#[test]
fn neighbors_and_literal_escapes_are_preserved_without_a_second_decode() {
    let mut neighbors = String::from("\u{fdcf}\u{fdf0}\u{1fdd0}");
    for plane in 0..=16 {
        neighbors.push(char::from_u32((plane << 16) | 0xfffd).unwrap());
    }
    let encoded: String = neighbors.chars().map(escaped).collect();
    let text = snapshot(r#""job":"\\uFFFF","vendor":{"\\udbff\\udfff":0}"#)
        .replace("blue", &encoded)
        .replace("末项", &format!(r"{neighbors}\\uFFFF"));
    let rows = accepted(&text);
    assert_eq!(rows[1]["name"], format!("fixture@{neighbors}.service"));
    assert_eq!(rows[1]["description"], format!(r"{neighbors}\uFFFF"));
}

#[test]
fn decoded_plane_numbers_distinguish_full_length_names() {
    let prefix = "a".repeat(242) + "@";
    let first = format!("{prefix}\u{ffffd}.service");
    let second = format!("{prefix}\u{10fffd}.service");
    assert_eq!(second.len(), 255);
    let text = snapshot(r#""job":null"#).replace("first.service", &first)
        .replace("fixture@blue.service", &second.replace('\u{10fffd}', r"\udbff\udffd"));
    let rows = accepted(&text);
    assert_eq!(rows[0]["name"], first);
    assert_eq!(rows[1]["name"], second);
    rejected(&text.replace(r"\udbff", r"\udbbf")); // U+FFFFD, now a duplicate.
    rejected(&text.replace(r"\udffd", r"\udffdX"));
    rejected(&text.replace(r"\udffd", r"\udffe"));
}

#[test]
fn the_panel_checks_the_first_scalar_past_the_cut() {
    let prefix = "a".repeat(2045);
    let output = |tail: &str| snapshot(r#""job":0"#).replace("末项", &format!("{prefix}{tail}"));
    assert_eq!(accepted(&output(r"\ufffd"))[1]["description"], format!("{prefix}\u{fffd}"));
    let long = output(r"\udbff\udffd");
    assert!(Service::parse_output(&long, 0).is_err());
    let rows = Service::parse_output_for_panel(&long, 0).unwrap();
    assert_eq!(json!(rows)[1]["description"], format!("{prefix}…"));
    for tail in [r"\udbff\udffe", r"\udbff\udfff", r"\udbff\udff", r"\ufffd\u0000"] {
        assert!(Service::parse_output_for_panel(&output(tail), 0).is_err());
    }
}

#[test]
fn job_and_nested_metadata_limits_use_the_decoded_last_scalar() {
    let prefix = "界".repeat(681) + "x";
    for field in [r#""job":"!""#, r#""vendor":[{"!":0}]"#, r#""vendor":[{"text":"!"}]"#] {
        let output = |tail: &str| snapshot(field).replace('!', &format!("{prefix}{tail}"));
        assert_eq!(accepted(&output(r"\udbff\udffd"))[1]["active"], "failed");
        rejected(&output(r"\udbff\udffd0"));
        rejected(&output(r"\udbff\udfff"));
    }
}

#[test]
fn a_noncharacter_cannot_disguise_an_invalid_job_number_as_metadata() {
    for key in ["job", "job_id"] {
        let output = |suffix: &str, n: &str| snapshot(&format!(r#""{key}{suffix}":{n}"#));
        let expected = accepted(&output("", "4294967295"));
        for n in ["4294967296", "-1", "-0e-99999", "0e+0"] {
            rejected(&output("", n));
            assert_eq!(accepted(&output(r"\ufffd", n)), expected);
            rejected(&output(r"\ufffe", n));
            rejected(&output(r"\udbff\udfff", n));
        }
    }
}

#[test]
fn an_empty_snapshot_cannot_be_padded_with_noncharacters_or_partial_json() {
    let pad = " ".repeat(MAX_OUTPUT as usize - 6);
    assert_eq!(accepted(&format!("{pad}[]    ")), json!([]));
    assert!(rejected(&format!("{pad}      ")).contains("未返回"));
    for tail in ["[]\u{10ffff}", "[\u{10fffe}]", "[]\0   ", r#"["\udb"#] {
        assert_eq!(tail.len(), 6);
        assert!(rejected(&format!("{pad}{tail}")).contains("JSON"));
        assert!(rejected(&format!("{pad}{tail} ")).contains("256 KiB"));
    }
}

//! Synthetic responses to the fixed seven-field Docker query. No SSH or Docker.
use ops_ssh::Container;
use serde_json::{json, Value};

const END: &str = "HARBOR_DOCKER_END\n";

fn row(id: u32) -> Value {
    json!({
        "id": format!("{id:012x}"),
        "name": "9.demo_api-2",
        "image": "fixture.invalid:5000/仓库/api:v2",
        "state": "running",
        "status": "Up (health: pending)",
        "createdAt": "2026-12-01 12:00:00 +0000 UTC",
        "ports": "53/udp, [::1]:8443->443/tcp"
    })
}

#[track_caller]
fn decoded(output: &str) -> Value {
    serde_json::to_value(Container::parse_output(output, 0).unwrap()).unwrap()
}

#[track_caller]
fn reject_middle(line: &str) {
    let output = format!("{}\n{line}\n{}\n{END}", row(1), row(3));
    let error = Container::parse_output(&output, 0).unwrap_err();
    assert!(!error.contains("fixture.invalid") && !error.contains("9.demo_api-2"));
}

#[test]
fn escaped_name_punctuation_and_supplementary_image_text_round_trip() {
    let mut value = row(2);
    let image = "[2001:db8::1]:5000/仓库/e\u{301}-🚢:v2@sha256:abcd";
    value["image"] = json!(image);
    let line = value.to_string()
        .replace("9.demo_api-2", r"9\u002edemo\u005fapi\u002d2")
        .replace('🚢', r"\ud83d\udea2");
    value["group"] = json!("running");
    assert_eq!(decoded(&format!("{line}\n{END}")), json!([value]));

    for name in [r"api\uFF0Eprod", r"ap\u0456", r"api\ud83d\udea2", r"api\/2", "api:2", "api@2"] {
        reject_middle(&row(2).to_string().replace("9.demo_api-2", name));
    }
}

#[test]
fn raw_and_escaped_invisible_formatting_cannot_disguise_display_text() {
    for c in [
        '\u{ad}', '\u{180e}', '\u{2061}', '\u{2062}', '\u{2063}', '\u{2064}',
        '\u{206a}', '\u{206b}', '\u{206c}', '\u{206d}', '\u{206e}', '\u{206f}',
        '\u{fff9}', '\u{fffa}', '\u{fffb}',
    ] {
        for field in ["image", "status", "createdAt"] {
            let mut value = row(2);
            value[field] = json!(format!("{}Xtail", value[field].as_str().unwrap()));
            let line = value.to_string();
            reject_middle(&line.replace('X', &c.to_string()));
            reject_middle(&line.replace('X', &format!("\\u{:04x}", u32::from(c))));
        }
    }
}

#[test]
fn published_ranges_must_describe_one_to_one_mappings() {
    let mut value = row(2);
    for bad in [
        "8000-8002->80-81/tcp",
        "[2001:db8::1]:8000-8001 -> 80-82/UDP",
        ":::9000-9001->90",
        "127.0.0.1:9000->90-91/sctp",
        "1-65535->1-65534/tcp",
        "65534-65535->65535",
        "1-65536->1-65536/tcp",
        "0-1->0-1/udp",
        "80--81->80--81",
    ] {
        value["ports"] = json!(format!("53/udp, {bad}, 443->443/tcp"));
        reject_middle(&value.to_string().replace('>', r"\u003e"));
    }
}

#[test]
fn equal_width_ranges_preserve_endpoints_and_display_format() {
    for ports in [
        "1-65535/tcp, 1-65535->1-65535/SCTP",
        " [::]:65534-65535 -> 1-2/udp, :::1-2->65534-65535 ",
        "127.0.0.1:00001-00001->65535, 9000->80-80/tcp",
        "[::ffff:192.0.2.1]:100-102->201-203/tcp",
    ] {
        let mut value = row(2);
        value["ports"] = json!(ports);
        assert_eq!(decoded(&format!("{value}\n{END}"))[0]["ports"], ports);
    }
}

#[test]
fn status_text_cannot_supply_or_override_an_unknown_machine_state() {
    let mut value = row(2);
    value["status"] = json!("运行中 (health: pending)");
    let line = value.to_string();
    let valid = line.replace("running", r"runn\u0069ng");
    let parsed = decoded(&format!("{valid}\n{END}"));
    assert_eq!(parsed[0]["status"], value["status"]);
    assert_eq!(parsed[0]["group"], "running");

    for state in [r"runn\u0456ng", r"running\u00a0", "healthy", "running/paused", "future-state"] {
        reject_middle(&line.replace("running", state));
    }
    // Even a valid state cannot shadow a second, escaped spelling of the key.
    reject_middle(&line.replacen('{', r#"{"st\u0061te":"future-state","#, 1));
}

#[test]
fn resource_numbers_are_outside_the_fixed_query_schema() {
    // Keep number tokens on the wire. Parsing them into a Value here could
    // round a large integer or reject an exponent before the parser sees it.
    for number in ["-1", "-0.25", "18446744073709551616", "1e309", "-1e309"] {
        for field in ["cpuPercent", "memoryBytes", "pids", "status"] {
            let mut value = row(2);
            value[field] = json!("NUMBER");
            reject_middle(&value.to_string().replace(r#""NUMBER""#, number));
        }
    }
    let mut extra = row(2);
    extra["cpuPercent"] = json!(0);
    reject_middle(&extra.to_string());
}

#[test]
fn empty_and_repeated_snapshots_do_not_share_ids_or_merge_batches() {
    let first = row(42);
    let mut changed = first.clone();
    changed["state"] = json!("exited");
    changed["status"] = json!("Exited (0)");
    let initial = format!("{first}\n{END}");
    let next = format!("{changed}\n{END}");
    assert_eq!(decoded(&initial)[0]["group"], "running");
    assert!(Container::parse_output(&format!("{first}\n{next}"), 0)
        .unwrap_err().contains("重复 ID"));
    for joined in [format!("{END}{next}"), format!("{initial}{END}"), format!("[]\n{END}")] {
        assert!(Container::parse_output(&joined, 0).is_err());
    }
    assert_eq!(decoded(END), json!([]));
    assert_eq!(decoded(&next)[0]["group"], "stopped");
}

#[test]
fn truncated_surrogate_pairs_fail_even_with_a_complete_json_suffix_and_marker() {
    // A following slash would turn a lone backslash into a legal JSON escape.
    let mut value = row(2);
    value["image"] = json!("fixture.invalid/SHIP:v2");
    let line = value.to_string();
    let pair = r"\ud83d\udea2";
    for end in 1..pair.len() {
        reject_middle(&line.replace("SHIP", &pair[..end]));
    }
    for broken in [r"\udea2", r"\udea2\ud83d", r"\ud83d\u0041", r"\ud83d\ud83d"] {
        reject_middle(&line.replace("SHIP", broken));
    }
    let intact = line.replace("SHIP", pair);
    assert_eq!(decoded(&format!("{intact}\n{END}"))[0]["image"], "fixture.invalid/🚢:v2");
}

//! Exercise the public parser with synthetic Docker output and exit codes only.
use ops_ssh::Container;
use serde_json::{json, Value};

const END: &str = "HARBOR_DOCKER_END\n";
const STAMP: &str = "2024-02-29 23:59:59 -0330 ";
const MAX_OUTPUT: usize = 512 * 1024;
const MAX_LINE: usize = 16 * 1024;

fn row(id: usize) -> Value {
    json!({
        "id": format!("{id:012x}"),
        "name": "fixture-worker",
        "image": "fixture.invalid/app:7",
        "state": "running",
        "status": "Up 7 hours",
        "createdAt": format!("{STAMP}UTC"),
        "ports": ""
    })
}

#[track_caller]
fn reject(output: &str, code: i32) -> String {
    let error = Container::parse_output(output, code).err().expect("accepted invalid output");
    assert!(!error.contains("fixture") && !error.contains("000000000001"));
    error
}

fn escaped(c: char) -> String {
    c.encode_utf16(&mut [0; 2]).iter().map(|u| format!("\\u{u:04X}")).collect()
}

#[test]
fn noncharacters_fail_alone_and_inside_display_text_in_both_encodings() {
    let noncharacters = ('\u{fdd0}'..='\u{fdef}').chain((0..=16).flat_map(|plane| {
        [0xfffe, 0xffff].map(|end| char::from_u32(plane * 0x10000 + end).unwrap())
    }));
    assert_eq!(noncharacters.clone().count(), 66);
    for key in ["image", "status", "createdAt"] {
        let prefix = if key == "createdAt" { STAMP } else { "" };
        for text in ["MARK", "文MARK字"] {
            let mut middle = row(2);
            middle[key] = json!(format!("{prefix}{text}"));
            let batch = format!("{}\n{middle}\n{}\n{END}", row(1), row(3));
            for c in noncharacters.clone() {
                let raw = reject(&batch.replace("MARK", &c.to_string()), 0);
                assert!(raw.contains("格式异常"), "{key} {c:?}");
                let encoded = reject(&batch.replace("MARK", &escaped(c)), 0);
                assert!(encoded.contains("容器字段"), "{key} {c:?}");
            }
        }
    }
}

#[test]
fn nearby_scalars_and_literal_backslashes_survive_at_decoded_limits() {
    let tail = "\u{fdcf}\u{fdf0}\u{fffd}\\uFFFF\u{10fffd}";
    for (key, prefix, limit) in [("image", "", 512), ("status", "", 256), ("createdAt", STAMP, 64)] {
        let text = format!("{prefix}{}{tail}", "x".repeat(limit - prefix.len() - tail.len()));
        assert_eq!(text.len(), limit);
        let mut value = row(1);
        value[key] = json!(text);
        let line = value.to_string().replace('\u{10fffd}', r"\uDBFF\uDFFD");
        let rows = Container::parse_output(&format!("{line}\n{END}"), 0).unwrap();
        assert_eq!(json!(rows[0])[key], text);
        let over = line.replace(r"\uDFFD", r"\uDFFDx");
        assert!(reject(&format!("{over}\n{END}"), 0).contains("容器字段"));
    }
}

#[test]
fn command_diagnostics_require_a_shell_or_path_prefix_and_a_complete_word() {
    for phrase in ["docker: not found", "docker: command not found"] {
        for prefix in ["", "sh: ", "sh:", "\t", "/usr/bin/", "fixture\r"] {
            let line = format!("{prefix}{}!", phrase.to_ascii_uppercase());
            assert!(reject(&line, 1).contains("找不到"), "{line:?}");
        }
        for prefix in ["my", "pod-", ".", "文", "_", "9"] {
            assert_eq!(reject(&format!("{prefix}{phrase}"), 1), reject("", 1));
        }
        for suffix in ["ry", "文", "_", "９"] {
            let line = format!("{phrase}{suffix}: access denied");
            assert!(reject(&line, 1).contains("没有权限"), "{line}");
        }
    }
}

#[test]
fn fragments_cannot_supply_or_hide_a_complete_diagnostic() {
    let groups: &[(&str, &[&str])] = &[
        ("没有权限", &["permission denied", "access denied", "operation not permitted",
            "authorization denied", "not authorized", "forbidden"]),
        ("超时", &["timed out", "timeout", "deadline exceeded"]),
        ("守护进程", &["cannot connect to the docker daemon", "is the docker daemon running",
            "connection refused", "docker.sock: no such file", "docker.sock: connect: no such file",
            "failed to connect to the docker"]),
        ("模板", &["template parsing error", "can't evaluate field", "unknown flag", "template:"]),
        ("断开", &["connection closed", "broken pipe", "connection reset"]),
    ];
    for &(hint, phrases) in groups {
        for &phrase in phrases {
            for adjacent in ["x", "_", "文", "９"] {
                for fragment in [format!("{adjacent}{phrase}"), format!("{phrase}{adjacent}")] {
                    assert_eq!(reject(&fragment, 1), reject("", 1), "{fragment}");
                    let line = format!("{fragment} ({}){{", phrase.to_ascii_uppercase());
                    assert!(reject(&line, 1).contains(hint), "{line}");
                }
            }
        }
    }
}

#[test]
fn bare_cr_resumes_diagnostics_after_truncated_json_only_on_failed_exit() {
    let partial = r#"{"status":"fixture\rdocker: not found"#;
    assert_eq!(reject(partial, 1), reject("", 1));
    for separator in ["\r", "\r\n", "\n", "\r\r\n"] {
        let line = format!("{partial}{separator}connection reset{separator}access denied{partial}");
        assert!(reject(&line, 1).contains("没有权限"));
        let split = format!("permission{separator}denied");
        assert_eq!(reject(&split, 1), reject("", 1));
    }
    for ending in ["\r", "\r\r\n", "\n\r"] {
        reject(&END.replace('\n', ending), 0);
        reject(&format!("{}{ending}{END}", row(1)), 0);
    }
}

#[test]
fn empty_diagnostic_lines_and_a_final_word_obey_the_merged_byte_cap() {
    let mut output = "\r\n".repeat(MAX_OUTPUT / 2);
    for code in [0, 1] {
        assert_eq!(reject(&output, code), reject("", code));
    }
    let last = "fixture{docker: not found\rpermission denied";
    output.truncate(MAX_OUTPUT - last.len());
    output.push_str(last);
    assert_eq!(output.len(), MAX_OUTPUT);
    assert!(reject(&output, 1).contains("没有权限"));
    assert!(reject(&output, 124).contains("超时"));
    output.push('x');
    for code in [1, 124] {
        assert!(reject(&output, code).contains("512 KiB"));
    }
}

#[test]
fn unquoted_numbers_fail_before_duplicate_id_checks_at_the_wire_limit() {
    let first = row(1);
    for key in first.as_object().unwrap().keys() {
        let mut duplicate = first.clone();
        duplicate[key] = json!("NUMBER");
        let wire = duplicate.to_string();
        for number in ["-0", "-1", "18446744073709551616", "1e-9999", "1e309"] {
            let malformed = wire.replace(r#""NUMBER""#, number);
            let batch = format!("{first}\n{malformed}\n{END}");
            assert!(reject(&batch, 0).contains("格式异常"), "{key} {number}");
        }
        let (head, tail) = wire.split_once(r#""NUMBER""#).unwrap();
        let digits = "9".repeat(MAX_LINE - head.len() - tail.len());
        let full = format!("{head}{digits}{tail}");
        assert_eq!(full.len(), MAX_LINE);
        assert!(reject(&format!("{first}\n{full}\n{END}"), 0).contains("格式异常"));
        let over = format!("{head}{digits}9{tail}");
        assert!(reject(&format!("{first}\n{over}\n{END}"), 0).contains("16 KiB"));
    }
}

#[test]
fn exponent_like_ids_are_hex_text_even_at_the_row_limit() {
    // Both look like overflowing decimal numbers. Compare decoded hex strings.
    let mut first = row(0);
    first["id"] = json!("00000001e309");
    let mut batch = format!("{first}\n");
    for id in 2..2048 {
        batch.push_str(&format!("{}\n", row(id)));
    }
    let distinct = first.to_string().replace("1e309", r"2\u0065309");
    let duplicate = distinct.replace(r"2\u0065", r"1\u0065");
    let rows = Container::parse_output(&format!("{batch}{distinct}\n{END}"), 0).unwrap();
    assert_eq!(rows.len(), 2048);
    assert_eq!(json!(rows[2047])["id"], "00000002e309");
    assert!(reject(&format!("{batch}{duplicate}\n{END}"), 0).contains("重复 ID"));
    let over = format!("{batch}{distinct}\n{duplicate}\n{END}");
    assert!(reject(&over, 0).contains("2048"));
}

#[test]
fn repeated_full_port_ranges_do_not_hide_a_bad_middle_endpoint() {
    let mut value = row(1);
    let range = "1-65535->1-65535/tcp";
    let prefix = format!("{range}, ").repeat(45);
    let suffix = format!(", {range}").repeat(45);
    for end in ["65535", "65536", "-0001", "065535", "18446744073709551617"] {
        let middle = format!("1-{end}->1-{end}/tcp");
        let padding = " ".repeat(2048 - prefix.len() - middle.len() - suffix.len());
        let ports = format!("{prefix}{padding}{middle}{suffix}");
        assert_eq!(ports.len(), 2048);
        value["ports"] = json!(ports);
        let line = value.to_string().replace("->", r"\u002D\u003E");
        if end == "65535" {
            let rows = Container::parse_output(&format!("{line}\n{END}"), 0).unwrap();
            assert_eq!(json!(rows[0])["ports"], ports);
            let over = line.replacen("/tcp", "/tcp ", 1);
            assert!(reject(&format!("{over}\n{END}"), 0).contains("容器字段"));
        } else {
            assert!(reject(&format!("{line}\n{END}"), 0).contains("容器字段"));
        }
    }
}

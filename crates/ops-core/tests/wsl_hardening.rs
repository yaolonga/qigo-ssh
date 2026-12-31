use ops_core::wsl::{parse_distros, parse_distros_bytes, valid_distro, Distro};

fn utf16le(text: &str) -> Vec<u8> {
    text.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

#[test]
fn utf8_and_utf16le_with_or_without_bom_preserve_the_same_rows() {
    let table = "名称  状态  版本\r\n  Alpha  sToPpEd  1\r\n* 研发 Lab\t等待中 🕐\t2\r\n";
    let expected = parse_distros(table).unwrap();
    for prefix in ["", "\u{feff}"] {
        let text = format!("{prefix}{table}");
        assert_eq!(parse_distros_bytes(text.as_bytes()).unwrap(), expected);
        for suffix in ["", "\0", "\0\0"] {
            let bytes = utf16le(&format!("{text}{suffix}"));
            assert_eq!(parse_distros_bytes(&bytes).unwrap(), expected);
        }
    }
    let interleaved = b"A\0 \0R\0u\0n\0n\0i\0n\0g\0 \0\x32\0";
    assert_eq!(
        parse_distros_bytes(interleaved).unwrap(),
        parse_distros("A Running 2").unwrap()
    );
}

#[test]
fn empty_bytes_bom_and_utf16_header_only_are_empty_lists() {
    for text in ["", "\u{feff}", "NAME STATE VERSION\r\n", "\u{feff}名稱 狀態 版本"] {
        assert!(parse_distros_bytes(text.as_bytes()).unwrap().is_empty());
        assert!(parse_distros_bytes(&utf16le(text)).unwrap().is_empty());
    }
    assert!(parse_distros_bytes(&utf16le("\u{feff}\0")).unwrap().is_empty());
}

#[test]
fn invalid_encodings_never_yield_replacement_text_or_partial_rows() {
    let mut truncated = utf16le("Alpha Running 2");
    truncated.pop();
    let big_endian: Vec<_> = "\u{feff}Alpha Running 2"
        .encode_utf16()
        .flat_map(u16::to_be_bytes)
        .collect();
    for bytes in [
        truncated,
        big_endian,
        b"\xff\xfeA".to_vec(),
        b"Alpha Running 2\nBeta  Wait\xff  1".to_vec(),
        utf16le("\u{feff}\u{feff}Alpha Running 2"),
    ] {
        assert!(parse_distros_bytes(&bytes).is_err());
    }
    for surrogate in [0xd800_u16, 0xdc00] {
        let mut bytes = utf16le("\u{feff}Alpha Running 2\r\nBeta  Wait");
        bytes.extend(surrogate.to_le_bytes());
        bytes.extend(utf16le("  1"));
        let err = parse_distros_bytes(&bytes).unwrap_err();
        assert!(!err.contains("Alpha") && !err.contains("Beta"));
    }
}

#[test]
fn embedded_nuls_are_never_removed_from_a_target_or_state() {
    let row = "* Alpha  Running  2";
    for i in 0..row.len() {
        let mut corrupted = row.to_owned();
        corrupted.insert(i, '\0');
        assert!(parse_distros(&corrupted).is_err());
        assert!(parse_distros_bytes(corrupted.as_bytes()).is_err());
        assert!(parse_distros_bytes(&utf16le(&corrupted)).is_err());
    }
    assert!(parse_distros_bytes(b"\xef\xbb\xbfAlpha Run\0ning 2").is_err());
    assert!(parse_distros_bytes(&utf16le("Alpha Running 2\0\nBeta Running 1")).is_err());
}

#[test]
fn size_limit_applies_before_decoding_and_skipping_blanks() {
    const LIMIT: usize = 512 * 1024;
    let mut text = "\n".repeat(LIMIT);
    assert!(parse_distros(&text).unwrap().is_empty());
    text.push('\n');
    assert!(parse_distros(&text).is_err());
    let mut bytes = utf16le("Alpha Running 2");
    bytes.resize(LIMIT, 0);
    assert_eq!(parse_distros_bytes(&bytes).unwrap().len(), 1);
    bytes.extend([0, 0]);
    assert!(parse_distros_bytes(&bytes).is_err());
}

#[test]
fn empty_and_header_only_lists_have_no_implicit_default() {
    for input in [
        "",
        "\u{feff}",
        "\r\n \t\r\n",
        "\u{feff}  NAME    STATE   VERSION\r\n",
        "\n 名称\t状态\t版本\n",
        "名稱  狀態  版本",
    ] {
        assert_eq!(parse_distros(input).unwrap(), []);
    }
    let rows = parse_distros("Alpha Running 1\nBeta Stopped 2").unwrap();
    assert!(rows.iter().all(|row| !row.is_default));
}

#[test]
fn localized_names_states_order_and_star_survive_column_padding() {
    let rows = parse_distros(concat!(
        "\u{feff}\r\n  名稱        狀態       版本\r\n",
        "  Dev Box-1.0    已停止   1\r\n",
        "\r\n*研發 環境_2\t正在執行\t2\r\n",
        "  测试 Linux    正在运行     2",
    ))
    .unwrap();
    assert_eq!(
        rows,
        [
            Distro {
                name: "Dev Box-1.0".into(),
                state: "已停止".into(),
                version: 1,
                is_default: false,
            },
            Distro {
                name: "研發 環境_2".into(),
                state: "正在執行".into(),
                version: 2,
                is_default: true,
            },
            Distro {
                name: "测试 Linux".into(),
                state: "正在运行".into(),
                version: 2,
                is_default: false,
            },
        ]
    );
    assert!(rows.iter().all(|row| valid_distro(&row.name)));
}

#[test]
fn preserves_case_and_the_entire_unknown_state() {
    for state in [
        "rUnNiNg",
        "STOPPED",
        "Installing",
        "Not Running",
        "En cours d’exécution",
        "状況不明",
    ] {
        let rows = parse_distros(&format!("* Team Linux   {state}   2")).unwrap();
        assert_eq!(rows[0].name, "Team Linux");
        assert_eq!(rows[0].state, state);
    }
}

#[test]
fn missing_state_cannot_turn_a_multiword_name_into_a_different_target() {
    for separator in ["\t\t", "  ", "    ", " \t  "] {
        let row = format!("* Dev Box{separator}2");
        assert!(parse_distros(&row).is_err(), "{row:?}");
    }
    let rows = parse_distros("* Dev Box  Stopped    2\nBeta\tRunning\t\t1").unwrap();
    assert_eq!(rows[0].name, "Dev Box");
    assert_eq!(rows[1].state, "Running");
}

#[test]
fn rejects_ambiguous_targets_and_malformed_rows_as_a_batch() {
    for bad in [
        "Beta Not Running 2",
        "Beta  Test  Running 2",
        "Beta\tTest\tStopped\t1",
        "Beta  2",
        "Beta Running",
        "Beta Running 3",
        "Beta Stopped 01",
        "Beta Running 2 extra",
        "--bad Running 2",
        "Beta/Dev Running 2",
        "Beta🚀 Running 2",
        "NAME STATE VERSION",
        "** Beta Running 2",
        "*",
    ] {
        let input = format!("NAME STATE VERSION\nAlpha Running 1\n{bad}\nOmega Stopped 2");
        let err = parse_distros(&input).unwrap_err();
        assert!(!err.contains("Alpha") && !err.contains("Beta"));
    }
}

#[test]
fn rejects_duplicate_names_or_multiple_defaults_even_when_nonadjacent() {
    for last in [
        "开发 Dev   Running 2",
        "开发 dEV\tStopped\t1",
        "* Gamma Stopped 2",
    ] {
        let input = format!("* 开发 Dev  Running 2\nBeta Stopped 1\n{last}");
        assert!(parse_distros(&input).is_err());
    }
}

#[test]
fn controls_cannot_hide_in_blank_lines_padding_or_fields() {
    for bad in [
        "\u{000b}",
        "\u{000c}NAME STATE VERSION",
        "\u{0085}Beta Running 2",
        "*\rBeta Running 2",
        "Beta  \u{000b}Running 2",
        "Beta  Running\u{2028}2",
        "Beta Running 2\u{2029}",
        "Beta Run\0ning 2",
        "Beta\0 Running 2",
        "Beta R\u{001b}[31munning 2",
        "Beta R\u{007f}unning 2",
        "Beta R\u{202e}unning 2",
        "Beta R\u{2066}unning 2",
        "Beta R\u{feff}unning 2",
        "Beta R\u{200b}unning 2",
    ] {
        assert!(parse_distros(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn name_limit_counts_characters_and_state_limit_counts_utf8_bytes() {
    let name = "测".repeat(128);
    let state = "待".repeat(42) + "AB";
    let rows = parse_distros(&format!("{name}  {state}  2")).unwrap();
    assert_eq!(rows[0].name, name);
    assert_eq!(rows[0].state, state);
    assert!(parse_distros(&format!("{name}试  Running  2")).is_err());
    assert!(parse_distros(&format!("Beta  {state}C  2")).is_err());
}

#[test]
fn bounds_the_whole_line_before_trimming_or_skipping_it() {
    for line in ["", "NAME STATE VERSION", "* 测试  Running 2"] {
        let padded = format!("{line}{}", " ".repeat(1024 - line.len()));
        assert!(parse_distros(&format!("{padded}\r\n")).is_ok());
        assert!(parse_distros(&format!("{padded} \r\n")).is_err());
    }
    let long_gap = " ".repeat(64 * 1024);
    assert!(parse_distros(&format!("Alpha Running 1\nBeta{long_gap}Running 2")).is_err());
}

#[test]
fn row_limit_counts_only_distributions() {
    let mut text = String::from("名称  状态  版本\n\n");
    for i in 0..256 {
        text.push_str(&format!("发行版{i}   运行中   2\n"));
    }
    assert_eq!(parse_distros(&text).unwrap().len(), 256);
    text.push_str("Extra Running 1");
    assert!(parse_distros(&text).is_err());
}

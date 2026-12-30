use ops_ssh::{settings::{AppSettings, CursorStyle, FontFamily, Theme}, Store};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

fn customized() -> AppSettings {
    AppSettings {
        font_size: 18, font_family: FontFamily::DejaVu, theme: Theme::Light,
        scrollback: 12000, cursor_style: CursorStyle::Bar, cursor_blink: false,
    }
}

#[test]
fn absent_file_uses_original_terminal_defaults_without_writing() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().join("fresh"));
    assert_eq!(json!(db.settings().unwrap()), json!({
        "fontSize":14, "fontFamily":"default", "theme":"dark",
        "scrollback":5000, "cursorStyle":"block", "cursorBlink":true,
    }));
    assert!(!db.0.exists());
}

#[test]
fn inclusive_limits_survive_reopen_and_invalid_numbers_never_replace_file() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = db.0.join("settings.json");
    for (font_size, scrollback) in [(10,1000), (24,50000)] {
        let settings = AppSettings { font_size, scrollback, ..customized() };
        db.save_settings(settings).unwrap();
        assert_eq!(Store(db.0.clone()).settings().unwrap(), settings);
    }
    let before = fs::read(&path).unwrap();
    for font_size in [0,9,25,u32::MAX] {
        let bad = AppSettings { font_size, ..customized() };
        assert!(db.save_settings(bad).unwrap_err().contains("字号"));
    }
    for scrollback in [0,999,50001,u32::MAX] {
        let bad = AppSettings { scrollback, ..customized() };
        assert!(db.save_settings(bad).unwrap_err().contains("回溯"));
    }
    assert_eq!(fs::read(path).unwrap(), before);
}

#[test]
fn invalid_enums_types_and_partial_ipc_cannot_be_saved() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    assert!(AppSettings::from_input(json!({"theme":"light"})).is_err());
    assert!(AppSettings::from_input(json!([])).is_err());
    assert_eq!(AppSettings::from_input(json!(customized())).unwrap(), customized());
    for (key, value) in [
        ("fontFamily",json!("custom")), ("theme",json!("auto")), ("cursorStyle",json!("beam")),
        ("theme",json!({"light":null})), ("cursorBlink",json!("true")), ("cursorStyle",Value::Null),
        ("fontSize",json!(14.2)), ("scrollback",json!(-1)), ("scrollback",json!("2000")),
        ("fontSize",json!(25)), ("scrollback",json!(999)),
    ] {
        let mut invalid = json!(customized());
        invalid[key] = value;
        assert!(AppSettings::from_input(invalid.clone()).is_err(), "{key}");
        let path = db.0.join("settings.json");
        fs::write(&path, invalid.to_string()).unwrap();
        assert!(db.settings().is_err());
        assert!(db.save_settings(customized()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), invalid.to_string());
    }
}

#[test]
fn old_objects_default_missing_fields_and_never_echo_unknown_data() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = db.0.join("settings.json");
    let legacy = br#"  {"theme":"light","version":1,"future":[{"option":true}]}"#;
    fs::write(&path, legacy).unwrap();
    let settings = db.settings().unwrap();
    assert_eq!(settings, AppSettings { theme: Theme::Light, ..AppSettings::default() });
    assert_eq!(fs::read(&path).unwrap(), legacy);
    let mut input = json!(settings);
    input["unknown"] = json!(42);
    db.save_settings(AppSettings::from_input(input).unwrap()).unwrap();
    let saved: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(saved, json!(settings));
    assert_eq!(saved.as_object().unwrap().len(), 6);
}

#[test]
fn corrupt_duplicate_positional_and_oversized_files_need_explicit_reset() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = db.0.join("settings.json");
    for bytes in [
        b"".to_vec(), b"{broken".to_vec(), b"null".to_vec(), b"[]".to_vec(),
        br#"[14,"default","dark",5000,"block",true]"#.to_vec(),
        br#"{"fontSize":12,"fontSize":14}"#.to_vec(),
        format!("{{}}{}", " ".repeat(16384)).into_bytes(),
    ] {
        fs::write(&path, &bytes).unwrap();
        assert!(db.settings().unwrap_err().contains("保留"));
        assert!(db.save_settings(AppSettings::default()).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(db.reset_settings().unwrap(), AppSettings::default());
        assert_eq!(Store(db.0.clone()).settings().unwrap(), AppSettings::default());
        assert!(path.is_file());
    }
}

#[test]
fn atomic_replace_preserves_previous_file_and_leaves_no_temporary_files() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().join("data"));
    let path = db.0.join("settings.json");
    db.save_settings(customized()).unwrap();
    let previous = dir.path().join("previous");
    fs::hard_link(&path, &previous).unwrap();
    let next = AppSettings { cursor_style: CursorStyle::Underline, font_family: FontFamily::Menlo, ..customized() };
    db.save_settings(next).unwrap();
    assert_eq!(serde_json::from_slice::<AppSettings>(&fs::read(previous).unwrap()).unwrap(), customized());
    assert_eq!(Store(db.0.clone()).settings().unwrap(), next);
    assert_eq!(fs::read_dir(&db.0).unwrap().count(), 1);
    db.reset_settings().unwrap();
    assert_eq!(db.settings().unwrap(), AppSettings::default());
}

#[test]
fn directories_cannot_be_read_saved_or_reset_as_settings() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let path = db.0.join("settings.json");
    fs::create_dir(&path).unwrap();
    assert!(db.settings().is_err());
    assert!(db.save_settings(customized()).is_err());
    assert!(db.reset_settings().is_err());
    assert!(path.is_dir());
}

#[test]
fn v1_backup_is_isolated_and_reserves_settings_even_before_first_save() {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().join("data"));
    fs::create_dir(&db.0).unwrap();
    for name in ["settings.json", "SeTTings.JSON"] {
        let target = db.0.join(name);
        assert!(db.export_backup(&target).unwrap_err().contains("应用设置"));
        assert!(!target.exists());
    }
    db.save_settings(customized()).unwrap();
    let path = db.0.join("settings.json");
    assert!(db.export_backup(&path).is_err());
    assert_eq!(db.settings().unwrap(), customized());
    let backup = dir.path().join("settings.json");
    db.export_backup(&backup).unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&fs::read(&backup).unwrap()).unwrap(),
               json!({"version":1, "servers":[]}));
    let other = Store(dir.path().join("other"));
    other.import_backup(&backup).unwrap();
    assert!(!other.0.join("settings.json").exists());
    db.import_backup(&backup).unwrap();
    assert_eq!(db.settings().unwrap(), customized());
}

#[cfg(unix)]
#[test]
fn aliases_cannot_redirect_backups_or_settings_writes() {
    use std::os::unix::fs::symlink;
    let dir = tempdir().unwrap();
    let db = Store(dir.path().join("data"));
    fs::create_dir(&db.0).unwrap();
    let alias = dir.path().join("alias");
    symlink(&db.0, &alias).unwrap();
    assert!(db.export_backup(&alias.join("settings.json")).is_err());
    let path = db.0.join("settings.json");
    assert!(!path.exists());
    let other = dir.path().join("other");
    fs::write(&other, b"{}").unwrap();
    symlink(&other, &path).unwrap();
    assert!(db.settings().is_err());
    assert!(db.save_settings(customized()).is_err());
    assert!(db.reset_settings().is_err());
    assert!(path.is_symlink());
    assert_eq!(fs::read(other).unwrap(), b"{}");
}

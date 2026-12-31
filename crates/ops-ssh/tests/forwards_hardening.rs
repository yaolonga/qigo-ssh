//! Desktop forwarding rules only. The synthetic profiles have no pins, so even
//! a matching start request must fail before a worker can open a connection.
use ops_ssh::{ForwardKind, ForwardRule, Forwards, Store};
use serde_json::json;
use std::fs;
use tempfile::{tempdir, TempDir};

use ForwardKind::{Dynamic, Local, Remote};

fn fixture() -> (TempDir, Store, Forwards) {
    let dir = tempdir().unwrap();
    let db = Store(dir.path().into());
    let profiles = json!([
        {"id":"a","name":"甲","host":"a.invalid","port":22,"auth":"password","username":"demo"},
        {"id":"b","name":"乙","host":"b.invalid","port":22,"auth":"password","username":"demo"}
    ]);
    fs::write(db.file(), profiles.to_string()).unwrap();
    (dir, db, Forwards::default())
}

fn draft(kind: ForwardKind) -> ForwardRule {
    ForwardRule {
        id: String::new(),
        profile_id: "a".into(),
        name: "示例".into(),
        kind,
        local_host: "localhost".into(),
        local_port: 8080,
        remote_port: (kind == Remote).then_some(8080),
        target_host: (kind == Local).then(|| "service.invalid".into()),
        target_port: (kind == Local).then_some(80),
    }
}

#[test]
fn port_bounds_apply_to_each_listener_and_target() {
    let (_dir, db, mut runtime) = fixture();
    for (kind, field) in [
        (Local, "localPort"), (Local, "targetPort"), (Dynamic, "localPort"),
        (Remote, "localPort"), (Remote, "remotePort"),
    ] {
        let mut value = json!(draft(kind));
        for port in [json!(-1), json!(65536), json!(u64::MAX), json!(1.5), json!("80"), json!(true)] {
            value[field] = port;
            assert!(serde_json::from_value::<ForwardRule>(value.clone()).is_err(),
                    "{kind:?} {field} = {}", value[field]);
        }
        value[field] = json!(0);
        let zero = serde_json::from_value(value.clone()).unwrap();
        assert!(runtime.save(&db, zero).unwrap_err().contains("1–65535"));
        for port in [1, 65535] {
            value[field] = json!(port);
            let rule = serde_json::from_value(value.clone()).unwrap();
            let saved = runtime.save(&db, rule).unwrap();
            assert_eq!(json!(db.list_forwards().unwrap()[0])[field], port);
            runtime.delete(&db, &saved.id).unwrap();
        }
    }
    assert!(db.list_forwards().unwrap().is_empty());
    assert!(runtime.statuses().is_empty());
}

#[test]
fn loopback_allowlist_is_exact_and_wildcard_messages_keep_their_scope() {
    let (_dir, db, mut runtime) = fixture();
    for kind in [Local, Dynamic, Remote] {
        let mut rule = draft(kind);
        for host in ["127.0.0.1", "::1", "localhost"] {
            rule.local_host = host.into();
            rule = runtime.save(&db, rule).unwrap();
            assert_eq!(rule.local_host, host);
        }
        let message = if kind == Remote {
            "本机目标仅允许回环地址 127.0.0.1、::1 或 localhost，禁止通过远程转发访问局域网其他主机"
        } else {
            "仅允许监听回环地址 127.0.0.1、::1 或 localhost，禁止对外监听"
        };
        for host in [
            "*", "0.0.0.0", "::", "[::]", "0:0:0:0:0:0:0:0", "192.0.2.1", "2001:db8::1",
            "127.0.0.2", "127.1", "[::1]", "::ffff:127.0.0.1", "0:0:0:0:0:0:0:1", "::1%zone",
            "localhost.", "LOCALHOST", "host.invalid", " localhost", "localhost\n", "", " ",
            &"x".repeat(4096),
        ] {
            let bad = ForwardRule { local_host: host.into(), ..rule.clone() };
            assert_eq!(runtime.save(&db, bad).unwrap_err(), message);
        }
        assert_eq!(db.list_forwards().unwrap(), [rule.clone()]);
        runtime.delete(&db, &rule.id).unwrap();
    }
}

#[test]
fn local_targets_preserve_ip_literals_and_hostname_labels() {
    let (_dir, db, mut runtime) = fixture();
    let mut rule = draft(Local);
    let label = "x".repeat(63);
    let longest = format!("{label}.{label}.{label}.{}", "y".repeat(61));
    assert_eq!(longest.len(), 253);
    for host in [
        "192.0.2.1", "0.0.0.0", "255.255.255.255", "::", "2001:DB8::A", "::ffff:192.0.2.5",
        "localhost", "Service_2.Example-1.invalid", "192.0.2.999.invalid", &label, &longest,
    ] {
        rule.target_host = Some(host.into());
        rule = runtime.save(&db, rule).unwrap();
        assert_eq!(db.list_forwards().unwrap()[0].target_host.as_deref(), Some(host));
    }
    for host in [
        "", " ", "*", "example.", ".invalid", "a..invalid", "a-.invalid", "-a.invalid",
        "例子.invalid", "a b", "a\0b", "host\n", "https://a.invalid", "user@a.invalid",
        "a.invalid:80", "[::1]", "2001:db8:::1", "fe80::1%zone", "::ffff:192.0.2.256",
        &"x".repeat(64), &format!("{longest}y"), &"x".repeat(4096),
    ] {
        let bad = ForwardRule { target_host: Some(host.into()), ..rule.clone() };
        assert!(runtime.save(&db, bad).unwrap_err().contains("目标主机"));
    }
    assert_eq!(db.list_forwards().unwrap(), [rule]);
}

#[test]
fn names_are_single_line_and_bounded_in_utf8_bytes() {
    let (_dir, db, mut runtime) = fixture();
    let mut rule = draft(Dynamic);
    for name in ["a".repeat(128), "转".repeat(42) + "ab", "🧪".repeat(32)] {
        assert_eq!(name.len(), 128);
        rule.name = name.clone();
        rule = runtime.save(&db, rule).unwrap();
        assert_eq!(rule.name, name);
    }
    for name in [
        "", "\u{3000} ", "\t", "a\0b", "a\n", "\rb", "a\u{85}b", "a\u{2028}b", "a\u{2029}b",
        &"a".repeat(129), &"转".repeat(43), &"🧪".repeat(33), &"a".repeat(65536),
    ] {
        let bad = ForwardRule { name: name.into(), ..rule.clone() };
        assert_eq!(runtime.save(&db, bad).unwrap_err(), "规则名称不能为空，限单行 128 个 UTF-8 字节");
    }
    assert_eq!(db.list_forwards().unwrap(), [rule]);
}

#[test]
fn dotted_numeric_targets_must_be_unambiguous_ipv4_on_save_and_edit() {
    let (dir, db, mut runtime) = fixture();
    let saved = runtime.save(&db, draft(Local)).unwrap();
    let path = dir.path().join("forwards.json");
    let before = fs::read(&path).unwrap();
    for host in ["192.0.2.256", "999.0.0.1", "192.0.02.1", "127.1", "1.2.3", "1.2.3.4.5"] {
        for mut rule in [draft(Local), saved.clone()] {
            // A new rule must not fail just because the listener is taken.
            rule.local_port = 8081;
            rule.target_host = Some(host.into());
            let err = runtime.save(&db, rule).unwrap_err();
            assert!(err.contains("IPv4") && !err.contains(host), "{host}: {err}");
        }
    }
    assert_eq!(fs::read(path).unwrap(), before);
}

#[test]
fn old_numeric_target_can_be_repaired_but_cannot_start() {
    let (_dir, db, mut runtime) = fixture();
    let legacy = db.save_forward(ForwardRule {
        target_host: Some("192.0.2.999".into()), ..draft(Local)
    }).unwrap();
    let profiles = db.route("a").unwrap().profiles().to_vec();
    let err = runtime.start(&db, legacy.clone(), profiles, Default::default()).unwrap_err();
    assert!(err.contains("IPv4"), "{err}");
    assert!(runtime.statuses().is_empty());
    assert_eq!(db.list_forwards().unwrap(), [legacy.clone()]);
    let repaired = runtime.save(&db, ForwardRule {
        target_host: Some("192.0.2.9".into()), ..legacy
    }).unwrap();
    assert_eq!(db.list_forwards().unwrap(), [repaired]);
}

#[test]
fn missing_null_or_misplaced_fields_do_not_create_partial_rules() {
    let (_dir, db, mut runtime) = fixture();
    for kind in [Local, Dynamic, Remote] {
        for key in ["id", "profileId", "name", "localHost", "localPort"] {
            let mut value = json!(draft(kind));
            value.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<ForwardRule>(value.clone()).is_err());
            value[key] = json!(null);
            assert!(serde_json::from_value::<ForwardRule>(value).is_err());
        }
        for (key, invalid) in [("type", json!("other")), ("remoteHost", json!("0.0.0.0"))] {
            let mut value = json!(draft(kind));
            value[key] = invalid;
            assert!(serde_json::from_value::<ForwardRule>(value).is_err());
        }
        for (key, field) in [
            ("targetHost", json!("service.invalid")), ("targetPort", json!(80)),
            ("remotePort", json!(8080)),
        ] {
            let mut value = json!(draft(kind));
            if value.get(key).is_some() {
                value.as_object_mut().unwrap().remove(key);
                assert!(runtime.save(&db, serde_json::from_value(value.clone()).unwrap()).is_err());
                value[key] = json!(null);
            } else {
                value[key] = field;
            }
            assert!(runtime.save(&db, serde_json::from_value(value).unwrap()).is_err(),
                    "{kind:?} {key}");
        }
    }
    assert!(db.list_forwards().unwrap().is_empty());
}

#[test]
fn blank_or_unknown_owner_and_stale_ids_cannot_redirect_an_edit() {
    let (_dir, db, mut runtime) = fixture();
    let saved = runtime.save(&db, draft(Local)).unwrap();
    assert!(!saved.id.is_empty());
    for id in ["", "  ", "missing", &"x".repeat(4096)] {
        let bad = ForwardRule { profile_id: id.into(), ..saved.clone() };
        assert_eq!(runtime.save(&db, bad).unwrap_err(), "连接不存在");
        if !id.is_empty() {
            let bad = ForwardRule { id: id.into(), local_port: 8090, ..saved.clone() };
            assert_eq!(runtime.save(&db, bad).unwrap_err(), "转发规则不存在");
        }
    }
    let moved = ForwardRule { profile_id: "b".into(), ..saved.clone() };
    assert!(runtime.save(&db, moved).unwrap_err().contains("不能更改"));
    assert_eq!(db.list_forwards().unwrap(), [saved]);
}

#[test]
fn local_and_dynamic_conflict_across_profiles_within_each_address_family() {
    let (_dir, db, mut runtime) = fixture();
    let local = runtime.save(&db, draft(Local)).unwrap();
    let remote = runtime.save(&db, draft(Remote)).unwrap();
    let other = ForwardRule {
        profile_id: "b".into(), local_host: "127.0.0.1".into(), ..draft(Dynamic)
    };
    assert!(runtime.save(&db, other.clone()).unwrap_err().contains("本地监听地址"));
    let ipv6 = runtime.save(&db, ForwardRule { local_host: "::1".into(), ..other }).unwrap();
    let collision = ForwardRule { local_host: "::1".into(), ..local.clone() };
    assert!(runtime.save(&db, collision).unwrap_err().contains("本地监听地址"));
    let converted = runtime.save(&db, ForwardRule { id: local.id.clone(), ..draft(Dynamic) }).unwrap();
    assert_eq!(converted.id, local.id);
    assert_eq!(db.list_forwards().unwrap(), [converted, remote, ipv6]);
}

#[test]
fn remote_listener_is_unique_per_owner_and_local_target_can_be_shared() {
    let (_dir, db, mut runtime) = fixture();
    let first = runtime.save(&db, draft(Remote)).unwrap();
    let second = runtime.save(&db, ForwardRule { profile_id: "b".into(), ..draft(Remote) }).unwrap();
    let shared = runtime.save(&db, ForwardRule { remote_port: Some(65535), ..draft(Remote) }).unwrap();
    for id in [String::new(), shared.id.clone()] {
        let change = ForwardRule {
            id, local_host: "::1".into(), local_port: 1, ..draft(Remote)
        };
        assert!(runtime.save(&db, change).unwrap_err().contains("服务器监听端口"));
    }
    assert_eq!(db.list_forwards().unwrap(), [first, second, shared]);
}

#[test]
fn stale_start_requests_cannot_replace_a_saved_endpoint_or_skip_pin_checks() {
    let (_dir, db, mut runtime) = fixture();
    let profiles = db.route("a").unwrap().profiles().to_vec();
    for kind in [Local, Dynamic, Remote] {
        let saved = runtime.save(&db, draft(kind)).unwrap();
        let mut stale = saved.clone();
        match kind {
            Local => stale.target_host = Some("192.0.2.999".into()),
            Dynamic => stale.local_host = "*".into(),
            Remote => stale.remote_port = Some(0),
        }
        let err = runtime.start(&db, stale, profiles.clone(), Default::default()).unwrap_err();
        assert!(err.contains("已变更"));
        let err = runtime.start(&db, saved.clone(), profiles.clone(), Default::default()).unwrap_err();
        assert!(err.contains("指纹"));
        assert_eq!(db.list_forwards().unwrap(), [saved.clone()]);
        assert!(runtime.statuses().is_empty());
        runtime.delete(&db, &saved.id).unwrap();
    }
    let events = db.audit().read().unwrap().events;
    assert_eq!(events.len(), 6);
    assert!(events.iter().all(|event| event.action == "start" && !event.success));
}

#[test]
fn oversized_saved_rules_block_mutations_and_start_without_truncation() {
    let (dir, db, mut runtime) = fixture();
    let path = dir.path().join("forwards.json");
    let saved = runtime.save(&db, draft(Dynamic)).unwrap();
    let mut bytes = fs::read(&path).unwrap();
    bytes.resize(2 * 1024 * 1024, b' ');
    fs::write(&path, &bytes).unwrap();
    assert_eq!(db.list_forwards().unwrap(), [saved.clone()]);

    bytes.push(b' ');
    fs::write(&path, &bytes).unwrap();
    let profiles = db.route("a").unwrap().profiles().to_vec();
    for err in [
        runtime.save(&db, draft(Remote)).unwrap_err(),
        runtime.delete(&db, &saved.id).unwrap_err(),
        runtime.start(&db, saved, profiles, Default::default()).unwrap_err(),
    ] {
        assert!(err.contains("2 MiB"), "{err}");
    }
    assert_eq!(fs::read(path).unwrap(), bytes);
    assert!(runtime.statuses().is_empty());
}

use super::*;
use serde_json::json;
use std::{
    io::{self, ErrorKind, Read, Write},
    net::TcpListener,
    sync::mpsc,
    time::{Duration, Instant},
};

const TIMEOUT: Duration = Duration::from_secs(4);

impl relay::Channel for TcpStream {
    fn send_eof(&mut self) -> io::Result<()> { self.shutdown(Shutdown::Write) }
    fn close(&mut self) -> io::Result<()> { self.shutdown(Shutdown::Both) }
}

fn loopback() -> TcpListener { TcpListener::bind(("127.0.0.1", 0)).unwrap() }

fn connect(addr: SocketAddr) -> TcpStream {
    assert!(addr.ip().is_loopback());
    let stream = TcpStream::connect_timeout(&addr, TIMEOUT).unwrap();
    stream.set_read_timeout(Some(TIMEOUT)).unwrap();
    stream.set_write_timeout(Some(TIMEOUT)).unwrap();
    stream
}

fn rule(addr: SocketAddr) -> ForwardRule {
    ForwardRule {
        id: "test".into(), name: "模拟中继".into(), profile_id: "owner".into(),
        kind: ForwardKind::Local, local_host: "localhost".into(), local_port: addr.port(),
        remote_port: None, target_host: Some("unused.invalid".into()), target_port: Some(1234),
    }
}

fn wait_for(f: &Forwards, check: impl Fn(&ForwardState) -> bool) -> ForwardState {
    let since = Instant::now();
    loop {
        let state = f.jobs["test"].state();
        if check(&state) { return state; }
        assert!(since.elapsed() < TIMEOUT, "状态超时：{state:?}");
        thread::sleep(Duration::from_millis(5));
    }
}

fn running(f: &Forwards, addr: SocketAddr, active: usize) {
    wait_for(f, |s| *s == ForwardState::Running { listen_addr: addr, active_connections: active, last_error: None });
}

fn start_mock(f: &mut Forwards, addr: SocketAddr) -> mpsc::Receiver<TcpStream> {
    let (tx, rx) = mpsc::channel();
    f.spawn(rule(addr), vec!["jump".into(), "owner".into()], None, move |cancel, state, rule| {
        let mut pending = None;
        relay::serve(rule, cancel, state, |peer, host, port| {
            assert_eq!((host, port), ("unused.invalid", 1234));
            // Require one EAGAIN retry with the same originator for each open.
            if let Some(previous) = pending.take() {
                assert_eq!(previous, peer);
            } else {
                pending = Some(peer);
                return Err(ErrorKind::WouldBlock.into());
            }
            let pair = loopback();
            let upstream = connect(pair.local_addr()?);
            let channel = pair.accept()?.0;
            channel.set_nonblocking(true)?;
            tx.send(upstream).unwrap();
            Ok(channel)
        })
    }).unwrap();
    rx
}

#[test]
fn occupied_port_reports_error_and_releases_route() {
    let listener = loopback();
    let addr = listener.local_addr().unwrap();
    let mut f = Forwards::default();
    let _rx = start_mock(&mut f, addr);
    let error = wait_for(&f, |s| matches!(s, ForwardState::Error { .. }));
    let ForwardState::Error { message } = error else { unreachable!() };
    assert!(message.contains("已被占用") && message.contains(&addr.to_string()));
    assert!(f.ensure_idle("jump").is_ok());
    assert!(f.editable("test").is_ok());
}

#[test]
fn concurrent_clients_relay_binary_data_and_half_close_independently() {
    let addr = loopback().local_addr().unwrap();
    let mut f = Forwards::default();
    let rx = start_mock(&mut f, addr);
    running(&f, addr, 0);
    let mut first = connect(addr);
    let mut peer = rx.recv_timeout(TIMEOUT).unwrap();
    let mut second = connect(addr);
    let mut other = rx.recv_timeout(TIMEOUT).unwrap();
    running(&f, addr, 2);
    let status = serde_json::to_value(f.statuses()).unwrap();
    assert_eq!(status[0]["phase"], "running");
    assert_eq!(status[0]["listenAddr"], addr.to_string());
    assert_eq!(status[0]["activeConnections"], 2);

    let request: Vec<_> = (0..=255).cycle().take(64 * 1024 + 7).collect();
    first.write_all(&request).unwrap();
    first.shutdown(Shutdown::Write).unwrap();
    let mut bytes = Vec::new();
    peer.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, request);
    let response = vec![0xaa; request.len() + 19];
    peer.write_all(&response).unwrap();
    peer.shutdown(Shutdown::Write).unwrap();
    bytes.clear();
    first.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, response);
    running(&f, addr, 1);
    second.write_all(b"two").unwrap();
    let mut buf = [0; 3];
    other.read_exact(&mut buf).unwrap();
    assert_eq!(&buf, b"two");
    other.write_all(b"ok!").unwrap();
    second.read_exact(&mut buf).unwrap();
    assert_eq!(&buf, b"ok!");
    f.stop("test").unwrap().join().unwrap();
}

#[test]
fn stop_disconnects_both_ends_and_immediately_releases_listener() {
    let addr = loopback().local_addr().unwrap();
    let mut f = Forwards::default();
    let rx = start_mock(&mut f, addr);
    running(&f, addr, 0);
    let mut client = connect(addr);
    let mut peer = rx.recv_timeout(TIMEOUT).unwrap();
    running(&f, addr, 1);
    assert!(f.ensure_idle("owner").is_err());
    assert!(f.ensure_idle("jump").is_err());
    assert!(f.ensure_idle("unrelated").is_ok());
    assert!(f.editable("test").is_err());
    f.stop("test").unwrap().join().unwrap();
    assert!(f.statuses().is_empty());
    assert!(f.ensure_idle("jump").is_ok());
    for stream in [&mut client, &mut peer] {
        match stream.read(&mut [0]) {
            Ok(0) => {}
            Err(e) if e.kind() == ErrorKind::ConnectionReset => {}
            result => panic!("未断开：{result:?}"),
        }
    }
    let _rebound = TcpListener::bind(addr).unwrap();
}

#[test]
fn starting_locks_rule_and_path_and_stop_interrupts_transport() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut f = Forwards::default();
    let listener = loopback();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = mpsc::channel();
    f.spawn(rule(addr), vec!["jump".into(), "owner".into()], None, move |cancel, _, _| {
        let mut stream = connect(addr);
        cancel.watch(&stream)?;
        tx.send(()).unwrap();
        assert_eq!(stream.read(&mut [0]).unwrap(), 0);
        Err("模拟中断".into())
    }).unwrap();
    rx.recv_timeout(TIMEOUT).unwrap();
    let _peer = listener.accept().unwrap();
    assert_eq!(f.statuses()[0].state, ForwardState::Starting);
    assert!(f.save(&db, rule(addr)).unwrap_err().contains("先停止"));
    assert!(f.delete(&db, "test").unwrap_err().contains("先停止"));
    assert!(f.ensure_idle("jump").is_err());
    assert!(f.ensure_idle("owner").is_err());
    f.stop("test").unwrap().join().unwrap();
    assert!(f.statuses().is_empty());
}

#[test]
fn start_rechecks_saved_rule_path_and_pins_before_any_network_io() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let saved = json!([
        {"id":"jump", "name":"入口", "host":"jump.invalid", "port":22, "auth":"password", "username":"demo"},
        {"id":"owner", "name":"终点", "host":"owner.invalid", "port":22, "auth":"password",
         "username":"demo", "jumpProfileId":"jump"}
    ]);
    std::fs::write(db.file(), saved.to_string()).unwrap();
    let r = db.save_forward(ForwardRule { id: String::new(), ..rule(loopback().local_addr().unwrap()) }).unwrap();
    let profiles = db.route("owner").unwrap().profiles().to_vec();
    let mut f = Forwards::default();
    let mut stale = r.clone();
    stale.target_host = Some("other.invalid".into());
    assert!(f.start(&db, stale, profiles.clone(), HashMap::new()).unwrap_err().contains("变更"));
    let mut changed = profiles.clone();
    changed[0].username = "different".into();
    assert!(f.start(&db, r.clone(), changed, HashMap::new()).unwrap_err().contains("变更"));
    let err = f.start(&db, r, profiles, HashMap::new()).unwrap_err();
    assert!(err.contains("入口") && err.contains("指纹"));
    assert!(f.statuses().is_empty());
}

#[test]
fn refused_channel_leaves_existing_client_and_listener_usable() {
    let addr = loopback().local_addr().unwrap();
    let mut f = Forwards::default();
    let (tx, rx) = mpsc::channel();
    f.spawn(rule(addr), vec!["owner".into()], None, move |cancel, state, rule| {
        let mut opens = 0;
        relay::serve(rule, cancel, state, |_, _, _| {
            opens += 1;
            if opens == 2 { return Err(ErrorKind::ConnectionRefused.into()); }
            let pair = loopback();
            let upstream = connect(pair.local_addr()?);
            let channel = pair.accept()?.0;
            channel.set_nonblocking(true)?;
            tx.send(upstream).unwrap();
            Ok(channel)
        })
    }).unwrap();
    running(&f, addr, 0);
    let mut first = connect(addr);
    let mut upstream = rx.recv_timeout(TIMEOUT).unwrap();
    let _refused = connect(addr);
    wait_for(&f, |s| matches!(s, ForwardState::Running {
        active_connections: 1, last_error: Some(msg), ..
    } if msg.contains("拒绝")));
    upstream.write_all(b"ok").unwrap();
    let mut data = [0; 2];
    first.read_exact(&mut data).unwrap();
    assert_eq!(&data, b"ok");
    let _third = connect(addr);
    let _peer = rx.recv_timeout(TIMEOUT).unwrap();
    running(&f, addr, 2);
    f.stop("test").unwrap().join().unwrap();
}

#[test]
fn saved_multihop_start_can_stop_during_first_loopback_handshake() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let entry = loopback();
    let inner = loopback();
    let pin = format!("SHA256:{}", "A".repeat(43));
    let saved = json!([
        {"id":"jump", "name":"入口", "host":"127.0.0.1", "port":entry.local_addr().unwrap().port(),
         "auth":"password", "username":"demo", "fingerprint":pin},
        {"id":"owner", "name":"终点", "host":"127.0.0.1", "port":inner.local_addr().unwrap().port(),
         "auth":"password", "username":"demo", "jumpProfileId":"jump", "fingerprint":pin}
    ]);
    std::fs::write(db.file(), saved.to_string()).unwrap();
    let r = db.save_forward(ForwardRule { id: String::new(), ..rule(loopback().local_addr().unwrap()) }).unwrap();
    let profiles = db.route("owner").unwrap().profiles().to_vec();
    let mut f = Forwards::default();
    f.start(&db, r.clone(), profiles, HashMap::new()).unwrap();
    entry.set_nonblocking(true).unwrap();
    let since = Instant::now();
    let mut peer = loop {
        match entry.accept() {
            Ok((peer, _)) => break peer,
            Err(e) if e.kind() == ErrorKind::WouldBlock && since.elapsed() < TIMEOUT =>
                thread::sleep(Duration::from_millis(5)),
            _ => panic!("未收到回环握手"),
        }
    };
    peer.set_nonblocking(false).unwrap();
    peer.set_read_timeout(Some(TIMEOUT)).unwrap();
    let mut banner = [0; 4];
    peer.read_exact(&mut banner).unwrap();
    assert_eq!(&banner, b"SSH-");
    assert!(f.ensure_idle("owner").is_err() && f.ensure_idle("jump").is_err());
    let since = Instant::now();
    f.stop(&r.id).unwrap().join().unwrap();
    assert!(since.elapsed() < TIMEOUT);
    assert!(f.statuses().is_empty());
    inner.set_nonblocking(true).unwrap();
    assert_eq!(inner.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
}

mod dynamic;

#[test]
fn audit_tracks_binding_and_worker_exit_instead_of_registration() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut f = Forwards::default();
    let start = |f: &mut Forwards, addr| {
        f.spawn(rule(addr), vec!["owner".into()], Some((db.audit(), Target::default())),
            |cancel, state, rule| relay::serve::<TcpStream>(rule, cancel, state, |_, _, _| {
                Err(ErrorKind::ConnectionRefused.into())
            })).unwrap();
    };
    let busy = loopback();
    start(&mut f, busy.local_addr().unwrap());
    wait_for(&f, |s| matches!(s, ForwardState::Error { .. }));
    let addr = loopback().local_addr().unwrap();
    start(&mut f, addr);
    running(&f, addr, 0);
    f.stop("test").unwrap().join().unwrap();
    let rows = db.audit().read().unwrap().events;
    assert_eq!(rows.iter().rev().map(|r| (r.action.as_str(), r.success)).collect::<Vec<_>>(),
        [("start", false), ("start", true), ("stop", true)]);
}

#[test]
fn audit_of_rejected_forward_excludes_login_secrets_and_profile_fields() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let profile = serde_json::from_value(json!({
        "id":"", "name":"转发节点", "host":"example.invalid", "port":22,
        "auth":"password", "username":"fixture-login"
    })).unwrap();
    let owner = db.save(profile).unwrap();
    let r = db.save_forward(ForwardRule {
        id: String::new(), profile_id: owner.id.clone(), ..rule(loopback().local_addr().unwrap())
    }).unwrap();
    let secrets = HashMap::from([(owner.id.clone(), Secret::new("fake-forward-password".into()))]);
    let mut f = Forwards::default();
    // Missing pin, so this is rejected before DNS or SSH.
    assert!(f.start(&db, r, vec![owner.clone()], secrets).is_err());
    let snapshot = db.audit().read().unwrap();
    let event = &snapshot.events[0];
    assert_eq!(event.action, "start");
    assert!(!event.success);
    assert_eq!(event.server_id.as_ref(), Some(&owner.id));
    let raw = std::fs::read_to_string(snapshot.path).unwrap();
    for text in ["fake-forward-password", "fixture-login", "example.invalid", "unused.invalid"] {
        assert!(!raw.contains(text));
    }
}

#[test]
fn shutdown_records_a_single_stop_for_each_listener() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut f = Forwards::default();
    let addr = loopback().local_addr().unwrap();
    f.spawn(rule(addr), vec!["owner".into()], Some((db.audit(), Target::default())),
        |cancel, state, rule| relay::serve::<TcpStream>(rule, cancel, state, |_, _, _| {
            Err(ErrorKind::ConnectionRefused.into())
        })).unwrap();
    running(&f, addr, 0);
    f.shutdown();
    f.shutdown();
    wait_for(&f, |s| matches!(s, ForwardState::Stopped { message: None }));
    assert!(!f.active());
    let rows = db.audit().read().unwrap().events;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].action, "stop");
    assert!(rows[0].success);
}

mod reverse;

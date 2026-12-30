use super::*;

// Each local accept stands in for an inbound forwarded-tcpip channel. The
// separate control socket verifies cancellation precedes transport shutdown.
struct MockListener {
    listener: TcpListener,
    control: TcpStream,
}

impl remote::Listener for MockListener {
    type Stream = TcpStream;

    fn accept(&mut self) -> io::Result<TcpStream> {
        let (channel, peer) = self.listener.accept()?;
        assert!(peer.ip().is_loopback());
        channel.set_nonblocking(true)?;
        Ok(channel)
    }
}

impl Drop for MockListener {
    fn drop(&mut self) { let _ = self.control.write_all(b"cancel"); }
}

fn reverse(server: SocketAddr, target: SocketAddr) -> ForwardRule {
    ForwardRule {
        kind: ForwardKind::Remote, remote_port: Some(server.port()),
        target_host: None, target_port: None, ..rule(target)
    }
}

fn accept_local(listener: &TcpListener) -> TcpStream {
    listener.set_nonblocking(true).unwrap();
    let since = Instant::now();
    loop {
        match listener.accept() {
            Ok((socket, peer)) => {
                assert!(peer.ip().is_loopback());
                socket.set_nonblocking(false).unwrap();
                socket.set_read_timeout(Some(TIMEOUT)).unwrap();
                socket.set_write_timeout(Some(TIMEOUT)).unwrap();
                return socket;
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock && since.elapsed() < TIMEOUT =>
                thread::sleep(Duration::from_millis(5)),
            e => panic!("未接入本机服务：{e:?}"),
        }
    }
}

fn spawn_remote(f: &mut Forwards, db: &Store, target: SocketAddr) -> (SocketAddr, TcpStream) {
    let server = loopback();
    let addr = server.local_addr().unwrap();
    server.set_nonblocking(true).unwrap();
    let transport = loopback();
    let peer = connect(transport.local_addr().unwrap());
    let control = accept_local(&transport);
    control.set_nonblocking(true).unwrap();
    let audit = Some((db.audit(), Target::default()));
    f.spawn(reverse(addr, target), vec!["jump".into(), "owner".into()], audit, move |cancel, state, r| {
        cancel.watch(&control)?;
        let mut listener = Some(MockListener { listener: server, control });
        let mut first = true;
        remote::serve(r, cancel, state, |request| {
            assert_eq!(request, addr);
            assert_eq!(request.ip().to_string(), "127.0.0.1");
            if std::mem::take(&mut first) { return Err(ErrorKind::WouldBlock.into()); }
            Ok((listener.take().unwrap(), request.port()))
        })
    }).unwrap();
    running(f, addr, 0);
    (addr, peer)
}

fn closed(stream: &mut TcpStream) {
    match stream.read(&mut [0]) {
        Ok(0) => {}
        Err(e) if e.kind() == ErrorKind::ConnectionReset => {}
        result => panic!("未断开：{result:?}"),
    }
}

#[test]
fn remote_channels_relay_binary_and_half_closes_independently() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let service = loopback();
    let mut f = Forwards::default();
    let (addr, _control) = spawn_remote(&mut f, &db, service.local_addr().unwrap());
    let mut one = connect(addr);
    let mut local = accept_local(&service);
    let mut two = connect(addr);
    let mut second = accept_local(&service);
    running(&f, addr, 2);
    let status = json!(f.statuses());
    assert_eq!(status[0]["listenAddr"], addr.to_string());
    assert_eq!(status[0]["activeConnections"], 2);

    let request: Vec<u8> = (0..=255).cycle().take(65539).collect();
    one.write_all(&request).unwrap();
    one.shutdown(Shutdown::Write).unwrap();
    let mut bytes = Vec::new();
    local.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, request);
    bytes.reverse();
    local.write_all(&bytes).unwrap();
    local.shutdown(Shutdown::Write).unwrap();
    let mut reply = Vec::new();
    one.read_to_end(&mut reply).unwrap();
    assert_eq!(reply, bytes);
    running(&f, addr, 1);

    second.write_all(b"hello").unwrap();
    second.shutdown(Shutdown::Write).unwrap();
    reply.clear();
    two.read_to_end(&mut reply).unwrap();
    assert_eq!(reply, b"hello");
    two.write_all(b"ok").unwrap();
    two.shutdown(Shutdown::Write).unwrap();
    reply.clear();
    second.read_to_end(&mut reply).unwrap();
    assert_eq!(reply, b"ok");
    running(&f, addr, 0);
    f.stop("test").unwrap().join().unwrap();
}

#[test]
fn remote_stop_cancels_on_live_transport_releases_clients_guards_and_audits() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let service = loopback();
    let target = service.local_addr().unwrap();
    let mut f = Forwards::default();
    let (addr, mut control) = spawn_remote(&mut f, &db, target);
    let mut client = connect(addr);
    let mut local = accept_local(&service);
    running(&f, addr, 1);
    assert!(f.ensure_idle("jump").is_err() && f.ensure_idle("owner").is_err());
    assert!(f.save(&db, reverse(addr, target)).unwrap_err().contains("先停止"));
    assert!(f.delete(&db, "test").unwrap_err().contains("先停止"));
    std::fs::write(dir.path().join("forwards.json"), b"[").unwrap();
    assert!(db.list_forwards().is_err());
    assert_eq!(f.statuses()[0].rule, reverse(addr, target));
    f.stop("test").unwrap().join().unwrap();
    let mut bytes = Vec::new();
    control.read_to_end(&mut bytes).unwrap();
    assert_eq!(bytes, b"cancel");
    closed(&mut client);
    closed(&mut local);
    let _rebound = TcpListener::bind(addr).unwrap();
    assert!(f.statuses().is_empty() && f.ensure_idle("jump").is_ok() && f.ensure_idle("owner").is_ok());
    let events = db.audit().read().unwrap().events;
    assert_eq!(events.len(), 2);
    for (event, action) in events.iter().zip(["stop", "start"]) {
        assert_eq!(event.action, action);
        assert!(event.success);
        assert!(event.summary.ends_with(&format!("远程转发「模拟中继」 · 端口 {}", addr.port())));
    }
}

#[test]
fn remote_listen_denial_returns_stopped_with_message_and_can_retry() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut f = Forwards::default();
    let target = loopback().local_addr().unwrap();
    let addr = "127.0.0.1:18080".parse().unwrap();
    f.spawn(reverse(addr, target), vec!["owner".into()], Some((db.audit(), Target::default())),
        move |cancel, state, r| remote::serve::<MockListener>(r, cancel, state, |request| {
            assert_eq!(request, addr);
            Err(io::Error::new(ErrorKind::PermissionDenied, "mock-denied"))
        })).unwrap();
    wait_for(&f, |s| matches!(s, ForwardState::Stopped { message: Some(_) }));
    let status = json!(f.statuses());
    assert_eq!(status[0]["phase"], "stopped");
    let error = status[0]["message"].as_str().unwrap();
    for text in ["服务器拒绝", "127.0.0.1:18080", "占用", "权限", "策略"] {
        assert!(error.contains(text));
    }
    assert!(!error.contains("mock-denied"));
    assert!(!f.active() && f.ensure_idle("owner").is_ok() && f.editable("test").is_ok());
    let events = db.audit().read().unwrap().events;
    assert_eq!(events.len(), 1);
    assert!(!events[0].success && events[0].action == "start");
    let (_, _control) = spawn_remote(&mut f, &db, target);
    f.stop("test").unwrap().join().unwrap();
    assert!(f.statuses().is_empty());
}

#[test]
fn remote_target_refusal_only_closes_that_channel_then_recovers() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut f = Forwards::default();
    let service = loopback();
    let target = service.local_addr().unwrap();
    let (addr, _control) = spawn_remote(&mut f, &db, target);
    let mut first = connect(addr);
    let mut local = accept_local(&service);
    running(&f, addr, 1);
    drop(service);
    let mut refused = connect(addr);
    closed(&mut refused);
    wait_for(&f, |s| matches!(s, ForwardState::Running {
        active_connections: 1, last_error: Some(msg), ..
    } if msg.contains("本机目标")));
    first.write_all(b"ok").unwrap();
    let mut bytes = [0; 2];
    local.read_exact(&mut bytes).unwrap();
    assert_eq!(&bytes, b"ok");
    let service = TcpListener::bind(target).unwrap();
    let _next = connect(addr);
    let _next_local = accept_local(&service);
    running(&f, addr, 2);
    f.stop("test").unwrap().join().unwrap();
}

#[test]
fn remote_cancel_during_listen_retry_never_reports_started() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let mut f = Forwards::default();
    let target = loopback().local_addr().unwrap();
    let addr = "127.0.0.1:28080".parse().unwrap();
    let (tx, rx) = mpsc::channel();
    f.spawn(reverse(addr, target), vec!["owner".into()], Some((db.audit(), Target::default())),
        move |cancel, state, r| remote::serve::<MockListener>(r, cancel, state, |request| {
            tx.send(request).unwrap();
            Err(ErrorKind::WouldBlock.into())
        })).unwrap();
    assert_eq!(rx.recv_timeout(TIMEOUT).unwrap(), addr);
    assert_eq!(rx.recv_timeout(TIMEOUT).unwrap(), addr);
    assert_eq!(f.statuses()[0].state, ForwardState::Starting);
    f.stop("test").unwrap().join().unwrap();
    assert!(f.statuses().is_empty());
    let rows = db.audit().read().unwrap().events;
    assert_eq!(rows.len(), 2);
    assert!(rows[0].action == "stop" && rows[0].success);
    assert!(rows[1].action == "start" && !rows[1].success);
}

#[test]
fn remote_validates_both_ends_before_listening_and_never_resolves_localhost() {
    let server = "127.0.0.1:18080".parse().unwrap();
    let target = "127.0.0.1:8080".parse().unwrap();
    let mut r = reverse(server, target);
    assert_eq!(r.local_addr().unwrap(), target);
    r.local_host = "::1".into();
    assert_eq!(r.local_addr().unwrap(), "[::1]:8080".parse().unwrap());
    assert_eq!(r.remote_listener().unwrap(), server);
    let cancel = Cancel::default();
    let state = Mutex::new(ForwardState::Starting);
    for bad in [
        ForwardRule { local_host: "service.invalid".into(), ..r.clone() },
        ForwardRule { remote_port: Some(0), ..r.clone() },
        ForwardRule { local_port: 0, ..r.clone() },
    ] {
        assert!(remote::serve::<MockListener>(&bad, &cancel, &state, |_| panic!("不应请求监听")).is_err());
    }
    assert_eq!(*state.lock().unwrap(), ForwardState::Starting);
}

#[test]
fn remote_rejects_changed_server_port_and_unpinned_jump_before_ssh() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let entry = loopback();
    let addr = entry.local_addr().unwrap();
    let profiles = json!([
        {"id":"jump", "name":"入口", "host":"127.0.0.1", "port":addr.port(),
         "auth":"password", "username":"demo"},
        {"id":"owner", "name":"终点", "host":"127.0.0.1", "port":22, "jumpProfileId":"jump",
         "auth":"password", "username":"demo", "fingerprint":format!("SHA256:{}", "A".repeat(43))}
    ]);
    std::fs::write(db.file(), profiles.to_string()).unwrap();
    let mut f = Forwards::default();
    let saved = f.save(&db, ForwardRule {
        id: String::new(), ..reverse("127.0.0.1:18080".parse().unwrap(), addr)
    }).unwrap();
    let route = db.route("owner").unwrap().profiles().to_vec();
    let stale = ForwardRule { remote_port: Some(18081), ..saved.clone() };
    assert!(f.start(&db, stale, route.clone(), HashMap::new()).unwrap_err().contains("变更"));
    let error = f.start(&db, saved, route, HashMap::new()).unwrap_err();
    assert!(error.contains("入口") && error.contains("指纹"));
    assert!(f.statuses().is_empty());
    entry.set_nonblocking(true).unwrap();
    assert_eq!(entry.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
}

#[test]
fn remote_transport_loss_closes_active_channel_and_records_failed_stop() {
    let dir = tempfile::tempdir().unwrap();
    let db = Store(dir.path().into());
    let service = loopback();
    let mut f = Forwards::default();
    let (addr, control) = spawn_remote(&mut f, &db, service.local_addr().unwrap());
    let mut client = connect(addr);
    let mut local = accept_local(&service);
    running(&f, addr, 1);
    drop(control);
    wait_for(&f, |s| matches!(s, ForwardState::Error { message } if message.contains("SSH 连接已断开")));
    closed(&mut client);
    closed(&mut local);
    assert!(f.ensure_idle("owner").is_ok() && f.ensure_idle("jump").is_ok());
    let events = db.audit().read().unwrap().events;
    assert_eq!(events.len(), 2);
    assert!(events[0].action == "stop" && !events[0].success);
    assert!(events[1].action == "start" && events[1].success);
}

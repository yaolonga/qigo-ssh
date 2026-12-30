use super::*;
use crate::forwards::socks::Handshake;

const HELLO: &[u8] = &[5, 2, 2, 0];
const IPV4: &[u8] = &[5, 1, 0, 1, 192, 0, 2, 9, 1, 187];
const DOMAIN: &[u8] = b"\x05\x01\x00\x03\x0dMiXeD.invalid\x1f\x90";
const OK: &[u8] = &[5, 0, 0, 1, 0, 0, 0, 0, 0, 0];

fn dynamic() -> (Forwards, SocketAddr, mpsc::Receiver<(String, u16, TcpStream)>) {
    let addr = loopback().local_addr().unwrap();
    let mut f = Forwards::default();
    let (tx, rx) = mpsc::channel();
    let rule = ForwardRule {
        kind: ForwardKind::Dynamic, target_host: None, target_port: None, ..rule(addr)
    };
    f.spawn(rule, vec!["jump".into(), "owner".into()], None, move |cancel, state, rule| {
        let mut retry = None;
        relay::serve(rule, cancel, state, |peer, host, port| {
            let request = (peer, host.to_owned(), port);
            if let Some(previous) = retry.take() {
                assert_eq!(previous, request);
            } else {
                retry = Some(request);
                return Err(ErrorKind::WouldBlock.into());
            }
            match port {
                1 => return Err(ErrorKind::Other.into()),
                2 => return Err(ErrorKind::PermissionDenied.into()),
                3 => return Err(ErrorKind::NetworkUnreachable.into()),
                4 => return Err(ErrorKind::HostUnreachable.into()),
                5 => return Err(ErrorKind::ConnectionRefused.into()),
                _ => {}
            }
            let pair = loopback();
            let upstream = connect(pair.local_addr()?);
            let channel = pair.accept()?.0;
            channel.set_nonblocking(true)?;
            tx.send((host.to_owned(), port, upstream)).unwrap();
            Ok(channel)
        })
    }).unwrap();
    running(&f, addr, 0);
    (f, addr, rx)
}

fn expect(stream: &mut TcpStream, expected: &[u8]) {
    let mut actual = vec![0; expected.len()];
    stream.read_exact(&mut actual).unwrap();
    assert_eq!(actual, expected);
}

fn closed(stream: &mut TcpStream) {
    match stream.read(&mut [0]) {
        Ok(0) => {}
        Err(e) if e.kind() == ErrorKind::ConnectionReset => {}
        other => panic!("握手后未关闭：{other:?}"),
    }
}

#[test]
fn fragmented_connect_preserves_all_address_forms_and_network_order() {
    let (mut f, addr, rx) = dynamic();
    let mut ipv6 = vec![5, 1, 0, 4];
    ipv6.extend("2001:db8::5".parse::<std::net::Ipv6Addr>().unwrap().octets());
    ipv6.extend(65535u16.to_be_bytes());
    for (request, host, port) in [(IPV4, "192.0.2.9", 443), (DOMAIN, "MiXeD.invalid", 8080),
                                  (&ipv6, "2001:db8::5", 65535)] {
        let mut client = connect(addr);
        client.write_all(&HELLO[..2]).unwrap();
        client.write_all(&HELLO[2..]).unwrap();
        expect(&mut client, &[5, 0]);
        for byte in request { client.write_all(&[*byte]).unwrap(); }
        expect(&mut client, OK);
        let (actual_host, actual_port, _channel) = rx.recv_timeout(TIMEOUT).unwrap();
        assert_eq!((actual_host.as_str(), actual_port), (host, port));
    }
    f.stop("test").unwrap().join().unwrap();
}

#[test]
fn pipelined_data_and_half_close_relay_while_another_handshake_is_idle() {
    let (mut f, addr, rx) = dynamic();
    let mut idle = connect(addr);
    idle.write_all(&[5, 255]).unwrap();
    let mut client = connect(addr);
    let body: Vec<_> = (0u8..=255).cycle().take(32789).collect();
    client.write_all(&[HELLO, DOMAIN, &body].concat()).unwrap();
    client.shutdown(Shutdown::Write).unwrap();
    let (_, _, mut upstream) = rx.recv_timeout(TIMEOUT).unwrap();
    upstream.write_all(b"response").unwrap();
    expect(&mut client, &[5, 0]);
    expect(&mut client, OK);
    expect(&mut client, b"response");
    expect(&mut upstream, &body);
    closed(&mut upstream);
    running(&f, addr, 1);
    assert!(f.ensure_idle("jump").is_err() && f.editable("test").is_err());
    f.stop("test").unwrap().join().unwrap();
    closed(&mut idle);
    closed(&mut client);
    assert!(f.statuses().is_empty());
    let _rebound = TcpListener::bind(addr).unwrap();
}

#[test]
fn rejects_unsupported_versions_methods_commands_and_address_type_without_opening() {
    let (mut f, addr, rx) = dynamic();
    for greeting in [&[4u8][..], &[5, 0], &[5, 2, 1, 2]] {
        let mut client = connect(addr);
        client.write_all(greeting).unwrap();
        expect(&mut client, &[5, 255]);
        closed(&mut client);
    }
    for (request, code) in [(&[4u8][..], 1), (&[5, 2, 0, 1], 7), (&[5, 3, 0, 1], 7),
                            (&[5, 1, 0, 9], 8)] {
        let mut client = connect(addr);
        client.write_all(&[HELLO, request].concat()).unwrap();
        expect(&mut client, &[5, 0]);
        expect(&mut client, &[5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
        closed(&mut client);
    }
    assert!(rx.try_recv().is_err());
    f.stop("test").unwrap().join().unwrap();
}

#[test]
fn malformed_or_truncated_connect_drops_only_that_client() {
    let (mut f, addr, rx) = dynamic();
    for request in [&[5u8, 1, 2, 1][..], &[5, 1, 0, 3, 0], &[5, 1, 0, 4, 1],
                    &[5, 1, 0, 3, 2, b'x', 0, 0, 80], &[5, 1, 0, 1, 192, 0, 2, 9, 0, 0]] {
        let mut client = connect(addr);
        client.write_all(&[HELLO, request].concat()).unwrap();
        client.shutdown(Shutdown::Write).unwrap();
        expect(&mut client, &[5, 0]);
        closed(&mut client);
    }
    assert!(rx.try_recv().is_err());
    running(&f, addr, 0);
    f.stop("test").unwrap().join().unwrap();
}

#[test]
fn open_failure_codes_never_report_success_or_stop_listener() {
    let (mut f, addr, rx) = dynamic();
    for code in 1..=5 {
        let mut client = connect(addr);
        client.write_all(&[HELLO, &IPV4[..8], &[0, code]].concat()).unwrap();
        expect(&mut client, &[5, 0]);
        expect(&mut client, &[5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
        closed(&mut client);
    }
    let mut client = connect(addr);
    client.write_all(&[HELLO, IPV4].concat()).unwrap();
    expect(&mut client, &[5, 0]);
    expect(&mut client, OK);
    let _channel = rx.recv_timeout(TIMEOUT).unwrap();
    running(&f, addr, 1);
    f.stop("test").unwrap().join().unwrap();
}

#[test]
fn handshake_deadline_is_absolute_and_maximum_length_frames_are_bounded() {
    let now = Instant::now();
    let mut handshake = Handshake::new(now);
    let mut empty = io::Cursor::new(Vec::<u8>::new());
    assert!(matches!(handshake.poll(&mut empty, now + Duration::from_secs(5)),
                     Err(e) if e.kind() == ErrorKind::TimedOut));
    let (mut f, addr, rx) = dynamic();
    let mut client = connect(addr);
    let mut frame = vec![5, 255];
    frame.extend([0; 255]);
    frame.extend([5, 1, 0, 3, 255]);
    frame.extend([b'x'; 255]);
    frame.extend([0, 80]);
    client.write_all(&frame).unwrap();
    expect(&mut client, &[5, 0]);
    closed(&mut client);
    assert!(rx.try_recv().is_err());
    f.stop("test").unwrap().join().unwrap();
}

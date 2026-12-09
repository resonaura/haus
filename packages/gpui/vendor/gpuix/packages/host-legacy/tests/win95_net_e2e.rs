/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Non-Tokio Win95 networking, TLS 1.3 `X25519MLKEM768`, HTTP/1.1, RFC 6455 WebSocket,
//! CSPRNG, and `ChaCha20-Poly1305` credential store end-to-end verification.

#![cfg(feature = "target-win95")]

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Arc;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use aws_lc_rs::digest;
use base64::Engine as _;
use haus_desktop_legacy::net::tls_config::{TlsConnectOpts, build_tls_client_config};
use haus_desktop_legacy::net::types::{NetBackend, NetEvent, SocketCommand};
use haus_desktop_legacy::net::win95::{
    Win95HttpClient, Win95NetBackend, Win95WebSocketClient, Win95WsMessage,
};
use haus_desktop_legacy::tls::{cert_sha256, hybrid_required_crypto_provider};
use haus_desktop_legacy::win95::{
    fill_win95_random, mix_input_entropy, resolve_win95_appdata_dir, win95_cred_delete,
    win95_cred_read, win95_cred_write,
};
use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair, SanType};
use rustls::ServerConfig;
use rustls::server::WebPkiClientVerifier;

struct LoopbackCerts {
    ca_pem: String,
    leaf_fp: String,
    hybrid_server: Arc<ServerConfig>,
    classical_server: Arc<ServerConfig>,
}

fn classical_only_provider() -> rustls::crypto::CryptoProvider {
    let mut provider = rustls::crypto::aws_lc_rs::default_provider();
    provider.kx_groups = vec![rustls::crypto::aws_lc_rs::kx_group::X25519];
    provider
}

fn make_loopback_certs() -> LoopbackCerts {
    let ca_key = KeyPair::generate().unwrap();
    let mut ca_params = CertificateParams::new(vec!["Haus Win95 Test CA".to_string()]).unwrap();
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let ca_cert = ca_params.self_signed(&ca_key).unwrap();

    let leaf_key = KeyPair::generate().unwrap();
    let mut leaf_params = CertificateParams::new(vec!["localhost".to_string()]).unwrap();
    leaf_params
        .subject_alt_names
        .push(SanType::IpAddress("127.0.0.1".parse().unwrap()));
    let leaf_cert = leaf_params.signed_by(&leaf_key, &ca_cert, &ca_key).unwrap();

    let leaf_fp = cert_sha256(leaf_cert.der().as_ref())
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":");

    let build_server = |provider: Arc<rustls::crypto::CryptoProvider>| -> Arc<ServerConfig> {
        let mut cfg = ServerConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13])
            .unwrap()
            .with_client_cert_verifier(WebPkiClientVerifier::no_client_auth())
            .with_single_cert(
                vec![leaf_cert.der().clone(), ca_cert.der().clone()],
                rustls::pki_types::PrivateKeyDer::Pkcs8(leaf_key.serialize_der().into()),
            )
            .unwrap();
        cfg.send_tls13_tickets = 0;
        Arc::new(cfg)
    };

    let b64 = base64::engine::general_purpose::STANDARD.encode(ca_cert.der().as_ref());
    let ca_pem = format!("-----BEGIN CERTIFICATE-----\n{b64}\n-----END CERTIFICATE-----\n");

    LoopbackCerts {
        ca_pem,
        leaf_fp,
        hybrid_server: build_server(Arc::new(hybrid_required_crypto_provider())),
        classical_server: build_server(Arc::new(classical_only_provider())),
    }
}

fn ws_accept_key(key: &str) -> String {
    let mut input = key.trim().as_bytes().to_vec();
    input.extend_from_slice(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    let hash = digest::digest(&digest::SHA1_FOR_LEGACY_USE_ONLY, &input);
    base64::engine::general_purpose::STANDARD.encode(hash.as_ref())
}

fn spawn_sync_tls_server(server_cfg: Arc<ServerConfig>) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(tcp) = stream else { break };
            let cfg = server_cfg.clone();
            std::thread::spawn(move || {
                let Ok(conn) = rustls::ServerConnection::new(cfg) else {
                    return;
                };
                let mut tls = rustls::StreamOwned::new(conn, tcp);
                let mut buf = [0u8; 4096];
                let mut req = Vec::new();
                while !req.windows(4).any(|w| w == b"\r\n\r\n") {
                    let Ok(n) = tls.read(&mut buf) else { return };
                    if n == 0 {
                        return;
                    }
                    req.extend_from_slice(&buf[..n]);
                }
                let head = String::from_utf8_lossy(&req);
                let path = head
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");

                if path == "/chunked" {
                    let resp = concat!(
                        "HTTP/1.1 200 OK\r\n",
                        "Content-Type: text/plain\r\n",
                        "Transfer-Encoding: chunked\r\n",
                        "Connection: close\r\n\r\n",
                        "5\r\nwin95\r\n",
                        "6\r\n-mlkem\r\n",
                        "0\r\n\r\n"
                    );
                    let _ = tls.write_all(resp.as_bytes());
                    let _ = tls.flush();
                } else if path == "/ws" {
                    let ws_key = head
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            k.eq_ignore_ascii_case("sec-websocket-key").then(|| v.trim())
                        })
                        .unwrap_or("");
                    let accept = ws_accept_key(ws_key);
                    let resp = format!(
                        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
                    );
                    let _ = tls.write_all(resp.as_bytes());
                    let _ = tls.flush();

                    let mut hdr = [0u8; 2];
                    if tls.read_exact(&mut hdr).is_err() {
                        return;
                    }
                    let len = (hdr[1] & 0x7F) as usize;
                    let mut mask = [0u8; 4];
                    if tls.read_exact(&mut mask).is_err() {
                        return;
                    }
                    let mut payload = vec![0u8; len];
                    if tls.read_exact(&mut payload).is_err() {
                        return;
                    }
                    for (i, b) in payload.iter_mut().enumerate() {
                        *b ^= mask[i & 3];
                    }
                    let mut out_text = vec![0x81u8, payload.len() as u8];
                    out_text.extend_from_slice(&payload);
                    let out_bin = vec![0x82u8, 4, 0xCA, 0xFE, 0x19, 0x95];
                    let _ = tls.write_all(&out_text);
                    let _ = tls.write_all(&out_bin);
                    let _ = tls.flush();
                } else {
                    let body = r#"{"ok":true,"os":"win95-rtm"}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = tls.write_all(resp.as_bytes());
                    let _ = tls.flush();
                }
            });
        }
    });
    port
}

#[test]
fn win95_net_backend_and_sync_http_ws_enforce_tls13_x25519mlkem768_without_tokio() {
    let certs = make_loopback_certs();
    let hybrid_port = spawn_sync_tls_server(certs.hybrid_server.clone());
    let classical_port = spawn_sync_tls_server(certs.classical_server.clone());

    let hybrid_opts = TlsConnectOpts {
        host: "127.0.0.1".into(),
        port: hybrid_port,
        servername: Some("localhost".into()),
        ca: Some(certs.ca_pem.clone()),
        extra_ca: None,
        reject_unauthorized: true,
        min_version: Some("TLSv1.3".into()),
        max_version: Some("TLSv1.3".into()),
        ecdh_curve: Some("X25519MLKEM768".into()),
        no_ticket: true,
        no_delay: true,
    };
    let tls_cfg = Arc::new(
        build_tls_client_config(&hybrid_opts).expect("build hybrid TLS 1.3 client config"),
    );

    // 1) Win95HttpClient HTTPS/1.1 Content-Length + Transfer-Encoding: chunked over X25519MLKEM768.
    let http = Win95HttpClient::with_tls_config(tls_cfg.clone());
    let resp = http
        .request_sync("GET", &format!("https://localhost:{hybrid_port}/status"), &[], &[])
        .expect("HTTPS/1.1 GET over TLS 1.3 ML-KEM");
    assert_eq!(resp.status, 200);
    assert_eq!(String::from_utf8_lossy(&resp.body), r#"{"ok":true,"os":"win95-rtm"}"#);

    let chunked = http
        .request_sync("GET", &format!("https://localhost:{hybrid_port}/chunked"), &[], &[])
        .expect("HTTPS/1.1 chunked GET over TLS 1.3 ML-KEM");
    assert_eq!(chunked.status, 200);
    assert_eq!(String::from_utf8_lossy(&chunked.body), "win95-mlkem");

    // 2) Classical-only server MUST be rejected when hybrid X25519MLKEM768 is required.
    let rejected = http.request_sync(
        "GET",
        &format!("https://localhost:{classical_port}/status"),
        &[],
        &[],
    );
    assert!(
        rejected.is_err(),
        "classical-only TLS server must fail hybrid X25519MLKEM768 requirement"
    );

    // 3) Win95WebSocketClient RFC 6455 WSS upgrade + text & binary frames over X25519MLKEM768.
    let mut ws = Win95WebSocketClient::connect(
        &format!("wss://localhost:{hybrid_port}/ws"),
        Some(tls_cfg.clone()),
    )
    .expect("WSS connect over TLS 1.3 ML-KEM");
    ws.send_text("hello-pentium").expect("send WS text frame");
    assert_eq!(
        ws.read_message().expect("read echoed text"),
        Win95WsMessage::Text("hello-pentium".into())
    );
    assert_eq!(
        ws.read_message().expect("read binary frame"),
        Win95WsMessage::Binary(vec![0xCA, 0xFE, 0x19, 0x95])
    );

    // 4) Win95NetBackend async JS bridge stream over rustls::StreamOwned + pinned fingerprint check.
    let (tx, rx) = mpsc::channel();
    let backend = Win95NetBackend::new(tx).expect("init Win95NetBackend");
    let conn_id = 42u32;
    backend.tls_connect(conn_id, hybrid_opts);

    let mut connected_fp = None;
    let mut kx_group = None;
    let mut received = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if let Ok(ev) = rx.recv_timeout(Duration::from_millis(25)) {
            match ev {
                NetEvent::TlsConnected { id, info, .. } if id == conn_id => {
                    assert_eq!(info.protocol, "TLSv1.3");
                    kx_group = info.kx_group;
                    connected_fp = info.fingerprint256;
                    assert!(backend.socket_send(
                        conn_id,
                        SocketCommand::Write(
                            b"GET /status HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
                                .to_vec(),
                        ),
                    ));
                }
                NetEvent::SocketData { id, data } if id == conn_id => {
                    received.extend_from_slice(&data);
                }
                NetEvent::SocketError { id, message } if id == conn_id => {
                    panic!("Win95NetBackend unexpected error: {message}");
                }
                _ => {}
            }
        }
        if String::from_utf8_lossy(&received).contains("win95-rtm") {
            break;
        }
    }
    assert_eq!(kx_group.as_deref(), Some("X25519MLKEM768"));
    assert_eq!(connected_fp.as_deref(), Some(certs.leaf_fp.as_str()));
    assert!(String::from_utf8_lossy(&received).contains(r#"{"ok":true,"os":"win95-rtm"}"#));
}

#[test]
fn win95_csprng_and_chacha20_credential_store_roundtrip() {
    mix_input_entropy(0x1995_0824_0400_0950);
    let mut a = [0u8; 64];
    let mut b = [0u8; 64];
    let _ = fill_win95_random(&mut a);
    let _ = fill_win95_random(&mut b);
    assert_ne!(a, [0u8; 64]);
    assert_ne!(a, b);

    let svc = format!("haus.test.win95.{}", std::process::id());
    let acct = "hub-session-token";
    let secret = "mlkem768-secret-token-1995";
    win95_cred_write(&svc, acct, secret).expect("seal credential with ChaCha20-Poly1305");

    let vault_dir = resolve_win95_appdata_dir()
        .join("Haus GPUIX")
        .join("credentials-win95");
    let raw_blobs: Vec<Vec<u8>> = std::fs::read_dir(&vault_dir)
        .expect("read encrypted vault dir")
        .filter_map(|e| e.ok())
        .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("c20p"))
        .map(|e| std::fs::read(e.path()).unwrap())
        .collect();
    assert!(!raw_blobs.is_empty(), "expected at least one .c20p blob");
    for blob in &raw_blobs {
        assert!(
            !blob.windows(secret.len()).any(|w| w == secret.as_bytes()),
            "credential blob on disk must be encrypted, never plaintext"
        );
    }

    let loaded = win95_cred_read(&svc, acct).expect("unseal credential");
    assert_eq!(loaded.as_deref(), Some(secret));

    assert!(win95_cred_delete(&svc, acct).expect("delete credential"));
    assert_eq!(win95_cred_read(&svc, acct).expect("read after delete"), None);
}

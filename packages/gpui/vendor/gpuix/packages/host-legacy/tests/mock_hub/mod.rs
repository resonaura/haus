/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use aws_lc_rs::digest;
use base64::Engine as _;
use haus_desktop_legacy::bundle::{load_bundle_from_path, load_embedded_bundle};
use haus_desktop_legacy::tls::{cert_sha256, hybrid_required_crypto_provider};
use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair, SanType};
use rustls::ServerConfig;
use rustls::server::WebPkiClientVerifier;
#[cfg(feature = "net-tokio")]
use tokio::io::{AsyncReadExt, AsyncWriteExt};
#[cfg(feature = "net-tokio")]
use tokio::net::TcpListener;
#[cfg(feature = "net-tokio")]
use tokio_rustls::TlsAcceptor;

pub fn load_real_bundle() -> String {
    if let Ok(Some(embedded)) = load_embedded_bundle() {
        return embedded;
    }
    let fallback = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(6)
        .expect("repo root")
        .join("apps/desktop/out/gpui-legacy/haus-legacy-bundle.js.gz");
    load_bundle_from_path(&fallback)
        .expect("Run `bun apps/desktop/scripts/gpui/legacy/build.ts` before running E2E tests")
}

pub struct MockHubCerts {
    pub ca_pem: String,
    pub server_config: Arc<ServerConfig>,
    pub leaf_fingerprint256: String,
}

pub fn generate_mock_hub_certs() -> MockHubCerts {
    let ca_key = KeyPair::generate().unwrap();
    let mut ca_params = CertificateParams::new(vec!["Haus Test Root CA".to_string()]).unwrap();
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

    let provider = Arc::new(hybrid_required_crypto_provider());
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

    let b64 = base64::engine::general_purpose::STANDARD.encode(ca_cert.der().as_ref());
    let ca_pem = format!("-----BEGIN CERTIFICATE-----\n{b64}\n-----END CERTIFICATE-----\n");

    MockHubCerts {
        ca_pem,
        server_config: Arc::new(cfg),
        leaf_fingerprint256: leaf_fp,
    }
}

fn ws_accept_key(client_key: &str) -> String {
    let mut input = Vec::from(client_key.trim().as_bytes());
    input.extend_from_slice(b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    let hash = digest::digest(&digest::SHA1_FOR_LEGACY_USE_ONLY, &input);
    base64::engine::general_purpose::STANDARD.encode(hash.as_ref())
}

fn encode_ws_text_frame(text: &str) -> Vec<u8> {
    let payload = text.as_bytes();
    let mut frame = vec![0x81u8];
    if payload.len() < 126 {
        frame.push(payload.len() as u8);
    } else {
        frame.push(126);
        frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    }
    frame.extend_from_slice(payload);
    frame
}

#[derive(Default)]
pub struct HubRecorder {
    pub requests: Vec<(String, String, String)>,
    pub light_on: bool,
    pub ws_connected: bool,
}

#[cfg(feature = "net-tokio")]
pub fn spawn_mock_hub_server(
    certs: &MockHubCerts,
) -> (u16, Arc<Mutex<HubRecorder>>, std::thread::JoinHandle<()>) {
    let std_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = std_listener.local_addr().unwrap().port();
    std_listener.set_nonblocking(true).unwrap();

    let acceptor = TlsAcceptor::from(certs.server_config.clone());
    let recorder = Arc::new(Mutex::new(HubRecorder::default()));
    let rec_clone = recorder.clone();

    let handle = std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let listener = TcpListener::from_std(std_listener).unwrap();
            loop {
                let Ok((tcp, _)) = listener.accept().await else { break };
                let acceptor = acceptor.clone();
                let rec = rec_clone.clone();
                tokio::spawn(async move {
                    let Ok(mut tls) = acceptor.accept(tcp).await else { return };
                    let mut buf = vec![0u8; 32 * 1024];
                    let mut total = Vec::new();
                    let header_end = loop {
                        let Ok(n) = tls.read(&mut buf).await else { return };
                        if n == 0 { return; }
                        total.extend_from_slice(&buf[..n]);
                        if let Some(pos) = total.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos;
                        }
                    };
                    let head = String::from_utf8_lossy(&total[..header_end]).to_string();
                    let mut body = total[header_end + 4..].to_vec();
                    let mut lines = head.split("\r\n");
                    let req_line = lines.next().unwrap_or("");
                    let mut parts = req_line.split_whitespace();
                    let method = parts.next().unwrap_or("GET").to_string();
                    let path = parts.next().unwrap_or("/").to_string();

                    let mut content_len = 0usize;
                    let mut ws_key = None;
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_len = v.trim().parse().unwrap_or(0);
                            } else if k.eq_ignore_ascii_case("sec-websocket-key") {
                                ws_key = Some(v.trim().to_string());
                            }
                        }
                    }
                    while body.len() < content_len {
                        let Ok(n) = tls.read(&mut buf).await else { break };
                        if n == 0 { break; }
                        body.extend_from_slice(&buf[..n]);
                    }
                    let body_str =
                        String::from_utf8_lossy(&body[..content_len.min(body.len())]).to_string();

                    if path.starts_with("/api/live") || path == "/api/ws" {
                        let accept = ws_accept_key(ws_key.as_deref().unwrap_or(""));
                        let resp = format!(
                            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
                        );
                        let _ = tls.write_all(resp.as_bytes()).await;
                        rec.lock().unwrap().ws_connected = true;
                        let hello = serde_json::json!({
                            "protocol": 1,
                            "instance": "mock-hub-1",
                            "sequence": 1,
                            "topic": "heartbeat",
                            "revision": "1",
                            "connected": true
                        }).to_string();
                        let _ = tls.write_all(&encode_ws_text_frame(&hello)).await;
                        if path == "/api/ws" {
                            let _ = tls.write_all(&encode_ws_text_frame("ws-mlkem-ok")).await;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(3000)).await;
                        return;
                    }

                    rec.lock().unwrap().requests.push((method.clone(), path.clone(), body_str.clone()));
                    let json_body = handle_mock_hub_route(&method, &path, &body_str, &rec);
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        json_body.len(),
                        json_body
                    );
                    let _ = tls.write_all(resp.as_bytes()).await;
                    let _ = tls.shutdown().await;
                });
            }
        });
    });
    (port, recorder, handle)
}

#[cfg(not(feature = "net-tokio"))]
pub fn spawn_mock_hub_server(
    certs: &MockHubCerts,
) -> (u16, Arc<Mutex<HubRecorder>>, std::thread::JoinHandle<()>) {
    use std::io::{Read as _, Write as _};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server_cfg = certs.server_config.clone();
    let recorder = Arc::new(Mutex::new(HubRecorder::default()));
    let rec_clone = recorder.clone();

    let handle = std::thread::spawn(move || {
        for incoming in listener.incoming() {
            let Ok(tcp) = incoming else { break };
            let cfg = server_cfg.clone();
            let rec = rec_clone.clone();
            std::thread::spawn(move || {
                let Ok(conn) = rustls::ServerConnection::new(cfg) else { return };
                let mut tls = rustls::StreamOwned::new(conn, tcp);
                let mut buf = [0u8; 16 * 1024];
                let mut total = Vec::new();
                let header_end = loop {
                    let Ok(n) = tls.read(&mut buf) else { return };
                    if n == 0 { return; }
                    total.extend_from_slice(&buf[..n]);
                    if let Some(pos) = total.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos;
                    }
                };
                let head = String::from_utf8_lossy(&total[..header_end]).to_string();
                let mut body = total[header_end + 4..].to_vec();
                let mut lines = head.split("\r\n");
                let req_line = lines.next().unwrap_or("");
                let mut parts = req_line.split_whitespace();
                let method = parts.next().unwrap_or("GET").to_string();
                let path = parts.next().unwrap_or("/").to_string();

                let mut content_len = 0usize;
                let mut ws_key = None;
                for line in lines {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            content_len = v.trim().parse().unwrap_or(0);
                        } else if k.eq_ignore_ascii_case("sec-websocket-key") {
                            ws_key = Some(v.trim().to_string());
                        }
                    }
                }
                while body.len() < content_len {
                    let Ok(n) = tls.read(&mut buf) else { break };
                    if n == 0 { break; }
                    body.extend_from_slice(&buf[..n]);
                }
                let body_str =
                    String::from_utf8_lossy(&body[..content_len.min(body.len())]).to_string();

                if path.starts_with("/api/live") || path == "/api/ws" {
                    let accept = ws_accept_key(ws_key.as_deref().unwrap_or(""));
                    let resp = format!(
                        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
                    );
                    let _ = tls.write_all(resp.as_bytes());
                    let _ = tls.flush();
                    rec.lock().unwrap().ws_connected = true;
                    let hello = serde_json::json!({
                        "protocol": 1,
                        "instance": "mock-hub-1",
                        "sequence": 1,
                        "topic": "heartbeat",
                        "revision": "1",
                        "connected": true
                    }).to_string();
                    let _ = tls.write_all(&encode_ws_text_frame(&hello));
                    if path == "/api/ws" {
                        let _ = tls.write_all(&encode_ws_text_frame("ws-mlkem-ok"));
                    }
                    let _ = tls.flush();
                    std::thread::sleep(std::time::Duration::from_millis(3000));
                    return;
                }

                rec.lock().unwrap().requests.push((method.clone(), path.clone(), body_str.clone()));
                let json_body = handle_mock_hub_route(&method, &path, &body_str, &rec);
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    json_body.len(),
                    json_body
                );
                let _ = tls.write_all(resp.as_bytes());
                let _ = tls.flush();
            });
        }
    });
    (port, recorder, handle)
}

fn handle_mock_hub_route(
    method: &str,
    path: &str,
    body_str: &str,
    rec: &Arc<Mutex<HubRecorder>>,
) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    match (method, path) {
        ("GET", "/api/auth/identity") => serde_json::json!({
            "hub": {
                "hubId": "hub-xp-1",
                "homeId": "home-xp-1",
                "name": "XP Test Home",
                "homeName": "XP Test Home",
                "onboarded": true
            }
        }).to_string(),
        ("POST", "/api/auth/resume") => serde_json::json!({
            "status": "active",
            "session": {
                "sessionId": "sess-xp-1",
                "hubId": "hub-xp-1",
                "homeId": "home-xp-1",
                "clientId": "client-xp-1",
                "clientRole": "admin",
                "clientName": "Haus XP",
                "issuedAt": now - 1000,
                "expiresAt": now + 86_400_000,
                "state": "active"
            }
        }).to_string(),
        ("GET", "/api/preferences") => serde_json::json!({
            "revision": "1",
            "preferences": { "theme": "dark" }
        }).to_string(),
        ("GET", "/api/rooms") => serde_json::json!({
            "rooms": [{ "id": "room-kitchen", "name": "Kitchen" }]
        }).to_string(),
        ("GET", "/api/devices") => serde_json::json!({
            "devices": [{
                "id": "dev-kitchen-light",
                "name": "Kitchen Ceiling",
                "category": "lighting",
                "roomId": "room-kitchen",
                "availability": "online",
                "endpoints": [{
                    "id": "ep-kitchen-light",
                    "name": "Kitchen Ceiling",
                    "haIdentity": { "domain": "light", "platform": "haus", "uniqueId": "ep-kitchen-light" },
                    "capabilities": [
                        { "id": "on_off", "kind": "binary", "operations": ["turn_on", "turn_off"] },
                        { "id": "brightness", "kind": "numeric", "operations": ["set"] }
                    ]
                }]
            }]
        }).to_string(),
        ("GET", "/api/states") => {
            let is_on = rec.lock().unwrap().light_on;
            serde_json::json!({
                "states": { "ep-kitchen-light": { "on_off": is_on, "brightness": 200 } }
            }).to_string()
        }
        ("POST", p) if p.contains("command") || p.contains("services") => {
            let mut st = rec.lock().unwrap();
            st.light_on = !body_str.contains("turn_off") && !body_str.contains("\"value\":false");
            serde_json::json!({
                "ok": true,
                "states": { "ep-kitchen-light": { "on_off": st.light_on, "brightness": 200 } }
            }).to_string()
        }
        ("POST", "/api/echo") => body_str.to_string(),
        _ => serde_json::json!({ "ok": true }).to_string(),
    }
}

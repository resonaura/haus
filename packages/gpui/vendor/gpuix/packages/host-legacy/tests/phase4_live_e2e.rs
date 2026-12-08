/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

mod mock_hub;

use std::collections::HashMap;

use gpuix_native::EventPayload;
use haus_desktop_legacy::js::{HostConfig, LegacyJsHost};
use mock_hub::{generate_mock_hub_certs, load_real_bundle, spawn_mock_hub_server};

#[test]
fn phase4_tls13_x25519mlkem768_https_fetch_and_ws_upgrade_work() {
    let certs = generate_mock_hub_certs();
    let (port, _rec, _srv) = spawn_mock_hub_server(&certs);

    let host = LegacyJsHost::new(HostConfig {
        platform: "win32".into(),
        arch: "ia32".into(),
        argv: vec!["haus-desktop-xp.exe".into()],
        env: HashMap::new(),
        headless: true,
    })
    .unwrap();

    let script = format!(
        r#"
      (async () => {{
        const tls = globalThis.__hausRequire('node:tls');
        const https = globalThis.__hausRequire('node:https');
        const crypto = globalThis.__hausRequire('node:crypto');
        const caPem = {ca_json};
        const expectedFp = {fp_json};

        const peerInfo = await new Promise((resolve, reject) => {{
          const sock = tls.connect({{
            host: '127.0.0.1',
            port: {port},
            ca: caPem,
            minVersion: 'TLSv1.3',
            maxVersion: 'TLSv1.3',
            ecdhCurve: 'X25519MLKEM768',
            secureOptions: crypto.constants.SSL_OP_NO_TICKET,
            rejectUnauthorized: true,
          }}, () => {{
            resolve({{
              protocol: sock.getProtocol(),
              kx: sock.getEphemeralKeyInfo(),
              reused: sock.isSessionReused(),
              fp: sock.getPeerCertificate().fingerprint256,
              authorized: sock.authorized,
            }});
            sock.destroy();
          }});
          sock.on('error', reject);
        }});
        if (peerInfo.protocol !== 'TLSv1.3') throw new Error('bad protocol: ' + peerInfo.protocol);
        if (peerInfo.kx?.name !== 'X25519MLKEM768') throw new Error('bad kx: ' + JSON.stringify(peerInfo.kx));
        if (peerInfo.reused !== false) throw new Error('session must not reuse');
        if (peerInfo.fp !== expectedFp) throw new Error('fp mismatch: ' + peerInfo.fp);

        const agent = new https.Agent({{ keepAlive: false }});
        agent.createConnection = (opts, cb) => tls.connect({{
          host: '127.0.0.1', port: {port}, ca: caPem, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ecdhCurve: 'X25519MLKEM768',
        }}, function() {{ cb(null, this); }});
        const echoed = await new Promise((resolve, reject) => {{
          const req = https.request('https://127.0.0.1:{port}/api/echo', {{ method: 'POST', agent }}, (res) => {{
            const chunks = [];
            res.on('data', (d) => chunks.push(d));
            res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
          }});
          req.on('error', reject);
          req.end('{{"hello":"mlkem"}}');
        }});
        if (echoed !== '{{"hello":"mlkem"}}') throw new Error('echo mismatch: ' + echoed);

        const wsFrame = await new Promise((resolve, reject) => {{
          const req = https.request('https://127.0.0.1:{port}/api/ws', {{
            agent,
            headers: {{
              Connection: 'Upgrade',
              Upgrade: 'websocket',
              'Sec-WebSocket-Version': '13',
              'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
            }},
          }});
          req.on('upgrade', (res, sock) => {{
            sock.on('data', (chunk) => {{
              const text = chunk.toString('utf8');
              if (text.includes('ws-mlkem-ok')) {{
                sock.destroy();
                resolve(text);
              }}
            }});
          }});
          req.on('error', reject);
          req.end();
        }});
        if (!wsFrame.includes('ws-mlkem-ok')) throw new Error('missing ws frame');

        console.log('tls-https-ws-ok');
        process.exit(0);
      }})();
    "#,
        ca_json = serde_json::to_string(&certs.ca_pem).unwrap(),
        fp_json = serde_json::to_string(&certs.leaf_fingerprint256).unwrap(),
        port = port,
    );

    host.eval_bundle(&script).unwrap();
    let code = host.run_until_exit().unwrap();
    let d = host.diagnostics();
    let d = d.lock().unwrap();
    assert!(d.uncaught_errors.is_empty(), "uncaught: {:?}", d.uncaught_errors);
    assert_eq!(code, 0, "logs: {:?}", d.logs);
}

#[test]
fn phase4_crypto_ipc_terminal_dgram_dns_and_fd_locks_work() {
    let tmp_dir = std::env::temp_dir().join(format!("haus-p4-locks-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).unwrap();
    let lock_path = tmp_dir.join("hub-session.lock");

    let host = LegacyJsHost::new(HostConfig {
        platform: "win32".into(),
        arch: "ia32".into(),
        argv: vec!["haus-desktop-xp.exe".into()],
        env: HashMap::new(),
        headless: true,
    })
    .unwrap();

    let script = format!(
        r#"
      (async () => {{
        const crypto = globalThis.__hausRequire('node:crypto');
        const fsP = globalThis.__hausRequire('node:fs/promises');
        const koffi = globalThis.__hausRequire('koffi');
        const dgram = globalThis.__hausRequire('node:dgram');
        const dnsP = globalThis.__hausRequire('node:dns/promises');
        const os = globalThis.__hausRequire('node:os');

        const a = crypto.generateKeyPairSync('x25519');
        const b = crypto.generateKeyPairSync('x25519');
        const s1 = crypto.diffieHellman({{ privateKey: a.privateKey, publicKey: b.publicKey }});
        const s2 = crypto.diffieHellman({{ privateKey: b.privateKey, publicKey: a.publicKey }});
        if (!s1.equals(s2) || s1.length !== 32) throw new Error('x25519 DH mismatch');
        const key = Buffer.from(crypto.hkdfSync('sha256', s1, Buffer.from('salt'), Buffer.from('info'), 32));
        const iv = crypto.randomBytes(12);
        const aad = Buffer.from('haus.terminal.v1');
        const c = crypto.createCipheriv('aes-256-gcm', key, iv);
        c.setAAD(aad);
        const ct = Buffer.concat([c.update('hello xp'), c.final()]);
        const tag = c.getAuthTag();
        const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
        d.setAAD(aad);
        d.setAuthTag(tag);
        const pt = Buffer.concat([d.update(ct), d.final()]).toString('utf8');
        if (pt !== 'hello xp') throw new Error('aes-gcm mismatch: ' + pt);

        const h1 = await fsP.open({lock_json}, 'a+');
        const k32 = koffi.load('kernel32.dll');
        const lockFn = k32.func('int __stdcall LockFileEx(intptr_t h, uint32_t f, uint32_t r, uint32_t l, uint32_t h2, void *o)');
        if (lockFn(h1.fd, 3, 0, 1, 0, koffi.alloc({{}})) !== 1) throw new Error('first lock failed');
        const h2 = await fsP.open({lock_json}, 'a+');
        if (lockFn(h2.fd, 3, 0, 1, 0, koffi.alloc({{}})) !== 0) throw new Error('second lock should fail');
        await h1.close();
        if (lockFn(h2.fd, 3, 0, 1, 0, koffi.alloc({{}})) !== 1) throw new Error('lock after release failed');
        await h2.close();

        const ifaces = os.networkInterfaces();
        if (!Object.keys(ifaces).length) throw new Error('empty networkInterfaces');
        const looked = await dnsP.lookup('127.0.0.1');
        if (looked.address !== '127.0.0.1') throw new Error('bad dns lookup');
        const udp = dgram.createSocket({{ type: 'udp4', reuseAddr: true }});
        await new Promise((resolve) => udp.bind(0, '127.0.0.1', resolve));
        const port = udp.address().port;
        const msgPromise = new Promise((resolve) => udp.once('message', (m) => resolve(m.toString('utf8'))));
        udp.send(Buffer.from('mdns-ping'), port, '127.0.0.1');
        if ((await msgPromise) !== 'mdns-ping') throw new Error('udp mismatch');
        await new Promise((resolve) => udp.close(resolve));

        console.log('p4-crypto-locks-udp-ok');
        process.exit(0);
      }})();
    "#,
        lock_json = serde_json::to_string(&lock_path.to_string_lossy().into_owned()).unwrap(),
    );

    host.eval_bundle(&script).unwrap();
    let code = host.run_until_exit().unwrap();
    let _ = std::fs::remove_dir_all(&tmp_dir);
    let diag = host.diagnostics();
    let d = diag.lock().unwrap();
    assert!(d.uncaught_errors.is_empty(), "uncaught: {:?}", d.uncaught_errors);
    assert_eq!(code, 0, "logs: {:?}", d.logs);
}

#[test]
fn phase4_real_bundle_live_hub_connects_over_tls13_mlkem_and_toggles_light() {
    let certs = generate_mock_hub_certs();
    let (port, rec, _srv) = spawn_mock_hub_server(&certs);

    let tmp_dir = std::env::temp_dir().join(format!("haus-p4-live-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).unwrap();
    let ca_file = tmp_dir.join("hub-ca.pem");
    std::fs::write(&ca_file, &certs.ca_pem).unwrap();

    let mut env = HashMap::new();
    env.insert("NODE_ENV".into(), "production".into());
    env.insert("HAUS_REDUCE_TRANSPARENCY".into(), "0".into());
    env.insert("LOCALAPPDATA".into(), tmp_dir.to_string_lossy().into_owned());
    env.insert("NODE_EXTRA_CA_CERTS".into(), ca_file.to_string_lossy().into_owned());

    let host = LegacyJsHost::new(HostConfig {
        platform: "win32".into(),
        arch: "ia32".into(),
        argv: vec!["haus-desktop-xp.exe".into(), "--live".into()],
        env,
        headless: true,
    })
    .unwrap();

    let saved_creds = serde_json::json!({
        "hubUrl": format!("https://127.0.0.1:{port}"),
        "transportTrust": {
            "version": 1,
            "policy": "hybrid-required",
            "origin": format!("https://127.0.0.1:{port}"),
            "peerFingerprint256": certs.leaf_fingerprint256,
            "verifiedAt": 1_780_000_000_000i64
        },
        "sessionId": "sess-xp-1",
        "sessionToken": "tok-xp-1",
        "hubId": "hub-xp-1",
        "homeId": "home-xp-1",
        "clientId": "client-xp-1",
        "clientName": "Haus XP",
        "clientRole": "admin",
        "expiresAt": 1_900_000_000_000i64
    })
    .to_string();

    let seed_script = format!(
        r#"
      (async () => {{
        const {{ AsyncEntry }} = globalThis.__hausRequire('@napi-rs/keyring');
        await new AsyncEntry('Haus GPUIX', 'hub-session').setPassword({creds_json});
      }})();
    "#,
        creds_json = serde_json::to_string(&saved_creds).unwrap(),
    );
    host.eval_bundle(&seed_script).unwrap();
    host.run_steps(5, 1).unwrap();

    let bundle = load_real_bundle();
    host.eval_bundle(&bundle).unwrap();
    let mut joined = String::new();
    for _ in 0..200 {
        host.run_steps(10, 5).unwrap();
        if let Some(r) = host.latest_renderer() {
            joined = r.get_all_text().join(" | ");
            if joined.contains("1 lights") || joined.contains("Kitchen Ceiling") {
                break;
            }
        }
    }

    let diag = host.diagnostics();
    let logs_snap = {
        let d = diag.lock().unwrap();
        assert!(d.uncaught_errors.is_empty(), "uncaught: {:?}", d.uncaught_errors);
        d.logs.clone()
    };

    let renderer = host.latest_renderer().expect("GpuixRenderer created by --live bundle");
    let reqs_snap = rec.lock().unwrap().requests.clone();
    assert!(
        joined.contains("1 lights") || joined.contains("Kitchen Ceiling"),
        "expected live Hub home data in LiveHome/HomeWorkspace, got: {}\nrequests={reqs_snap:?}\nlogs={logs_snap:?}",
        &joined[..joined.len().min(600)]
    );

    let find_clickable = |needle: &str| {
        let mut candidates: Vec<(usize, u64)> = renderer.with_tree(|tree| {
            fn collect_text(id: u64, tree: &gpuix_native::retained_tree::RetainedTree, out: &mut String) {
                if let Some(el) = tree.elements.get(&id) {
                    if let Some(ref c) = el.content { out.push_str(c); out.push(' '); }
                    for &ch in &el.children { collect_text(ch, tree, out); }
                }
            }
            tree.elements
                .iter()
                .filter(|(_, el)| el.events().contains("click") || el.events().contains("mousedown") || el.events().contains("mouseDown"))
                .filter_map(|(&id, _)| {
                    let mut s = String::new();
                    collect_text(id, tree, &mut s);
                    if s.contains(needle) { Some((s.len(), id)) } else { None }
                })
                .collect()
        });
        candidates.sort_by_key(|&(len, _)| len);
        candidates.first().map(|&(_, id)| id)
    };

    if find_clickable("Kitchen Ceiling").is_none() {
        if let Some(lights_tab) = find_clickable("Lights") {
            for ev in ["mousedown", "click", "mouseup"] {
                renderer.emit_event(EventPayload {
                    element_id: lights_tab as f64,
                    event_type: ev.to_string(),
                    x: Some(80.0),
                    y: Some(120.0),
                    button: Some(0),
                    click_count: Some(1),
                    is_right_click: Some(false),
                    ..Default::default()
                });
            }
            host.run_steps(20, 5).unwrap();
            joined = renderer.get_all_text().join(" | ");
        }
    }

    let target_id = find_clickable("Kitchen Ceiling").unwrap_or_else(|| {
        panic!("expected clickable Kitchen Ceiling control; all texts={}", &joined[..joined.len().min(1200)])
    });

    for ev in ["mousedown", "click", "mouseup"] {
        renderer.emit_event(EventPayload {
            element_id: target_id as f64,
            event_type: ev.to_string(),
            x: Some(120.0),
            y: Some(120.0),
            button: Some(0),
            click_count: Some(1),
            is_right_click: Some(false),
            ..Default::default()
        });
    }
    host.run_steps(30, 5).unwrap();

    // If clicking the tile opened LightModalPanel, click its power toggle button (`*-brightness-power` / `*-power`).
    if rec.lock().unwrap().requests.iter().all(|(_, p, _)| !p.ends_with("/command")) {
        let power_id = renderer.with_tree(|tree| {
            tree.elements
                .iter()
                .filter(|(_, el)| el.events().contains("click") || el.events().contains("mousedown") || el.events().contains("mouseDown"))
                .find(|(_, el)| {
                    el.test_id.as_deref().is_some_and(|t| t.ends_with("-power") || t.contains("toggle"))
                })
                .map(|(&id, _)| id)
        }).or_else(|| find_clickable("Off")).or_else(|| find_clickable("Turn on"));

        if let Some(pid) = power_id {
            for ev in ["mousedown", "click", "mouseup"] {
                renderer.emit_event(EventPayload {
                    element_id: pid as f64,
                    event_type: ev.to_string(),
                    x: Some(120.0),
                    y: Some(120.0),
                    button: Some(0),
                    click_count: Some(1),
                    is_right_click: Some(false),
                    ..Default::default()
                });
            }
            host.run_steps(45, 5).unwrap();
        }
    }

    let after_texts = renderer.get_all_text().join(" | ");
    let reqs = rec.lock().unwrap();
    let paths: Vec<&str> = reqs.requests.iter().map(|(_, p, _)| p.as_str()).collect();
    assert!(paths.contains(&"/api/auth/resume"), "expected /api/auth/resume over TLS1.3 ML-KEM, got {paths:?}");
    assert!(paths.contains(&"/api/devices"), "expected /api/devices, got {paths:?}");
    assert!(
        paths.iter().any(|p| p.contains("/api/devices/") && p.ends_with("/command")),
        "expected clicking Kitchen Ceiling in HomeWorkspace to send POST /api/devices/.../command, got {paths:?}\nafter_texts={}",
        &after_texts[..after_texts.len().min(800)]
    );
    assert!(reqs.light_on, "expected Kitchen Ceiling toggle to turn light ON on mock Hub");
    assert!(reqs.ws_connected, "expected HelperLive wss://.../api/live WebSocket upgrade");
    eprintln!("[e2e] --live Haus Hub verified over TLS 1.3 X25519MLKEM768: requests={:?}, ws={}", paths, reqs.ws_connected);
    drop(reqs);
    let _ = std::fs::remove_dir_all(&tmp_dir);
}

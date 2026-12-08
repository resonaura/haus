/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use gpuix_native::EventPayload;
use haus_desktop_legacy::bundle::{load_bundle_from_path, load_embedded_bundle};
use haus_desktop_legacy::js::{HostConfig, LegacyJsHost};

struct TempTestDir(PathBuf);

impl TempTestDir {
    fn new(prefix: &str) -> Self {
        static SEQ: AtomicUsize = AtomicUsize::new(0);
        let id = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{id}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create isolated test dir");
        Self(dir)
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn load_real_bundle() -> String {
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

fn win32_headless_config(extra_args: &[&str]) -> (TempTestDir, HostConfig) {
    let tmp = TempTestDir::new("haus-legacy-e2e");
    let mut argv = vec!["haus-desktop-xp.exe".to_string()];
    argv.extend(extra_args.iter().map(|s| s.to_string()));
    let mut env = HashMap::new();
    let root = tmp.0.to_string_lossy().into_owned();
    env.insert("NODE_ENV".to_string(), "production".to_string());
    env.insert("HAUS_REDUCE_TRANSPARENCY".to_string(), "0".to_string());
    env.insert("LOCALAPPDATA".to_string(), root.clone());
    env.insert("APPDATA".to_string(), root.clone());
    env.insert("USERPROFILE".to_string(), root.clone());
    env.insert("HOME".to_string(), root);
    (
        tmp,
        HostConfig {
            platform: "win32".to_string(),
            arch: "ia32".to_string(),
            argv,
            env,
            headless: true,
        },
    )
}

#[test]
fn canvas_shim_renders_svg_and_drop_shadow_to_png() {
    let (_tmp, cfg) = win32_headless_config(&[]);
    let host = LegacyJsHost::new(cfg).expect("host init");
    let script = r##"
      (async () => {
        const { createCanvas, loadImage } = globalThis.__hausRequire('@napi-rs/canvas');
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect x="8" y="8" width="48" height="48" rx="10" fill="#2563eb"/></svg>';
        const img = await loadImage('data:image/svg+xml;utf8,' + encodeURIComponent(svg));
        if (img.width !== 64 || img.height !== 64) throw new Error('bad svg dims: ' + img.width + 'x' + img.height);
        const canvas = createCanvas(96, 96);
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, 96, 96);
        ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
        ctx.shadowOffsetY = 3;
        ctx.shadowBlur = 6;
        ctx.drawImage(img, 16, 16, 64, 64);
        const data = ctx.getImageData(0, 0, 96, 96).data;
        const center = (48 * 96 + 48) * 4;
        if (data[center + 3] < 200 || data[center + 2] < 150) {
          throw new Error('expected blue pixel at center, got rgba=' + Array.from(data.slice(center, center + 4)).join(','));
        }
        const pngUrl = canvas.toDataURL('image/png');
        if (!pngUrl.startsWith('data:image/png;base64,') || pngUrl.length < 120) {
          throw new Error('invalid png output: ' + pngUrl.slice(0, 40));
        }
        console.log('canvas-ok:' + pngUrl.length);
        process.exit(0);
      })();
    "##;
    host.eval_bundle(script).expect("eval canvas test");
    let code = host.run_until_exit().expect("run canvas test");
    let diag = host.diagnostics();
    let d = diag.lock().unwrap();
    assert!(d.uncaught_errors.is_empty(), "uncaught: {:?}", d.uncaught_errors);
    assert_eq!(code, 0);
    assert!(d.logs.iter().any(|(_, m)| m.starts_with("canvas-ok:")), "logs: {:?}", d.logs);
}

#[test]
fn node_shims_crypto_zlib_os_and_keyring_work() {
    let (_tmp, cfg) = win32_headless_config(&[]);
    let host = LegacyJsHost::new(cfg).expect("host init");
    let script = r#"
      (async () => {
        const crypto = globalThis.__hausRequire('node:crypto');
        const zlib = globalThis.__hausRequire('node:zlib');
        const os = globalThis.__hausRequire('node:os');
        const { AsyncEntry } = globalThis.__hausRequire('@napi-rs/keyring');

        const hash = crypto.createHash('sha256').update('haus-xp').digest('hex');
        if (hash.length !== 64) throw new Error('bad sha256');
        const mac = crypto.createHmac('sha256', 'secret').update('msg').digest();
        if (!crypto.timingSafeEqual(mac, Buffer.from(mac))) throw new Error('timingSafeEqual failed');
        const uuid = crypto.randomUUID();
        if (!/^[0-9a-f-]{36}$/.test(uuid)) throw new Error('bad uuid: ' + uuid);

        const gz = zlib.gzipSync(Buffer.from('Liquid Glass on XP SP3'));
        const roundtrip = zlib.gunzipSync(gz).toString('utf8');
        if (roundtrip !== 'Liquid Glass on XP SP3') throw new Error('zlib mismatch');

        if (os.platform() !== 'win32' || os.arch() !== 'ia32') {
          throw new Error('unexpected os: ' + os.platform() + '/' + os.arch());
        }

        const entry = new AsyncEntry('Haus GPUIX', 'test-account');
        await entry.setPassword('top-secret');
        const got = await entry.getPassword();
        if (got !== 'top-secret') throw new Error('keyring get mismatch');
        const del = await entry.deleteCredential();
        if (!del || (await entry.getPassword()) !== null) throw new Error('keyring delete failed');

        console.log('shims-ok');
        process.exit(0);
      })();
    "#;
    host.eval_bundle(script).expect("eval node shims test");
    let code = host.run_until_exit().expect("run node shims test");
    let diag = host.diagnostics();
    let d = diag.lock().unwrap();
    assert!(d.uncaught_errors.is_empty(), "uncaught: {:?}", d.uncaught_errors);
    assert_eq!(code, 0);
    assert!(d.logs.iter().any(|(_, m)| m == "shims-ok"), "logs: {:?}", d.logs);
}

#[test]
fn real_bundle_check_native_passes() {
    let bundle = load_real_bundle();
    let (_tmp, cfg) = win32_headless_config(&["--check-native"]);
    let host = LegacyJsHost::new(cfg).expect("host init");
    host.eval_bundle(&bundle).expect("eval real bundle");
    let code = host.run_until_exit().expect("run check-native");
    let diag = host.diagnostics();
    let d = diag.lock().unwrap();
    assert!(d.uncaught_errors.is_empty(), "uncaught: {:?}", d.uncaught_errors);
    assert_eq!(code, 0, "expected exit code 0, logs: {:?}", d.logs);
    assert!(
        d.logs.iter().any(|(_, m)| m.contains("Haus GPUIX native win32/ia32")),
        "missing native check banner, logs: {:?}",
        d.logs
    );
}

#[test]
fn real_bundle_mounts_willow_house_preview_and_handles_click() {
    let bundle = load_real_bundle();
    let (tmp, cfg) = win32_headless_config(&["--demo"]);
    let host = LegacyJsHost::new(cfg).expect("host init");
    host.eval_bundle(&bundle).expect("eval real bundle");
    // Pump enough ticks for React 19 initial mount + effects + demo timers.
    host.run_steps(40, 2).expect("pump preview mount");

    let diag = host.diagnostics();
    {
        let d = diag.lock().unwrap();
        assert!(
            d.uncaught_errors.is_empty(),
            "uncaught errors during Willow House boot: {:?}\nlogs: {:?}",
            d.uncaught_errors,
            d.logs
        );
    }

    let renderer = host
        .latest_renderer()
        .expect("GpuixRenderer should have been constructed by unmodified index.tsx");
    assert!(renderer.is_initialized(), "GpuixRenderer.init() should have completed");
    let initial_batches = renderer.headless_batch_count();
    assert!(initial_batches > 0, "expected applyBatch commits, got 0");

    let texts = renderer.get_all_text();
    let joined = texts.join(" | ");
    assert!(
        texts.len() > 20,
        "expected rich Willow House text tree, got {} items: {}",
        texts.len(),
        joined
    );
    assert!(
        joined.contains("Willow House"),
        "expected Willow House Preview header in retained tree, got: {}",
        &joined[..joined.len().min(600)]
    );

    // Verify Liquid Glass / Haus custom shaders / backdrop blur are preserved in the retained tree.
    let (element_count, glass_or_shader_count, click_targets) = renderer.with_tree(|tree| {
        let mut effects = 0usize;
        let mut clickables = Vec::new();
        for (&id, el) in &tree.elements {
            if let Some(ref style) = el.style {
                if style.liquid_glass.is_some()
                    || style.shader.is_some()
                    || style.backdrop_blur.is_some_and(|b| b > 0.0)
                {
                    effects += 1;
                }
            }
            if el.events().contains("click") {
                clickables.push(id);
            }
        }
        (tree.elements.len(), effects, clickables)
    });
    assert!(
        element_count > 100,
        "expected full Willow House element tree (>100 nodes), got {element_count}"
    );
    assert!(
        glass_or_shader_count > 0,
        "expected Haus Liquid Glass / shader / backdropBlur descriptors to remain active in retained tree"
    );
    assert!(
        !click_targets.is_empty(),
        "expected interactive click targets in Willow House Preview"
    );

    // Find a clickable element whose subtree contains a real Willow House control
    // (such as "Floor Lamp" / "Lamp" or a room/section nav button) and click it.
    let target_id = renderer.with_tree(|tree| {
        fn subtree_text(id: u64, tree: &gpuix_native::retained_tree::RetainedTree, out: &mut String) {
            if let Some(el) = tree.elements.get(&id) {
                if let Some(ref c) = el.content {
                    out.push_str(c);
                    out.push(' ');
                }
                for &child in &el.children {
                    subtree_text(child, tree, out);
                }
            }
        }
        click_targets
            .iter()
            .copied()
            .find(|&id| {
                let mut s = String::new();
                subtree_text(id, tree, &mut s);
                s.contains("Lamp") || s.contains("Living Room") || s.contains("Lighting")
            })
            .unwrap_or(click_targets[0])
    });

    let batches_before_click = renderer.headless_batch_count();
    let text_before_click = renderer.get_all_text();
    renderer.emit_event(EventPayload {
        element_id: target_id as f64,
        event_type: "click".to_string(),
        x: Some(120.0),
        y: Some(120.0),
        button: Some(0),
        click_count: Some(1),
        is_right_click: Some(false),
        ..Default::default()
    });
    host.run_steps(20, 2).expect("pump click roundtrip");

    let batches_after_click = renderer.headless_batch_count();
    let text_after_click = renderer.get_all_text();
    eprintln!(
        "[e2e] Willow House Preview verified: elements={element_count}, glass/shader_nodes={glass_or_shader_count}, click_targets={}, batches={batches_before_click}->{batches_after_click}, text_nodes={}->{}",
        click_targets.len(),
        text_before_click.len(),
        text_after_click.len(),
    );
    assert!(
        batches_after_click > batches_before_click,
        "expected click on element {target_id} to trigger a React state update and applyBatch commit ({batches_before_click} -> {batches_after_click})"
    );

    let d = diag.lock().unwrap();
    assert!(
        d.uncaught_errors.is_empty(),
        "uncaught errors after click roundtrip: {:?}",
        d.uncaught_errors
    );
    drop(host);
    assert!(
        std::fs::read_dir(env!("CARGO_MANIFEST_DIR"))
            .unwrap()
            .flatten()
            .all(|e| !e.file_name().to_string_lossy().starts_with('\\')),
        "win32 path emulation leaked backslash-prefixed files into CARGO_MANIFEST_DIR"
    );
    let _ = tmp;
}

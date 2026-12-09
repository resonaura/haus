/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Embedded QuickJS-NG runtime (`rquickjs`, MIT) hosting the unmodified
//! Haus GPUIX React Desktop bundle inside a single PE32 executable.

pub mod canvas_ops;
pub mod canvas_shim;
pub mod crypto_shim;
pub mod fs_locks;
pub mod gpuix_bridge;
pub mod keyring_shim;
pub mod net_bridge;
pub mod node_shims;

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use gpuix_native::EmbeddedGpuixRenderer;
use rquickjs::{CatchResultExt, Context, Ctx, Function, Object, Promise, Runtime, Value};
use serde::Serialize;

use crate::net::{NetEngine, NetEvent};

use self::canvas_shim::{register_canvas_shim, CanvasStore};
use self::gpuix_bridge::{register_gpuix_bridge, GpuixBridgeState, HostEvent};
use self::keyring_shim::{register_keyring_shim, KeyringStore};
use self::net_bridge::{dispatch_net_event, register_net_bridge};
use self::node_shims::register_node_shims;

const URL_SHIM_JS: &str = include_str!("url_shim.js");
const BOOTSTRAP_JS: &str = include_str!("bootstrap.js");
const INTL_SHIM_JS: &str = include_str!("intl_shim.js");
const GPUIX_SHIM_JS: &str = include_str!("gpuix_shim.js");
const NET_MODULES_JS: &str = include_str!("net_modules.js");
const DGRAM_DNS_MODULES_JS: &str = include_str!("dgram_dns_modules.js");
const HTTP_MODULES_JS: &str = include_str!("http_modules.js");
const FETCH_SHIM_JS: &str = include_str!("fetch_shim.js");
const NODE_MODULES_JS: &str = include_str!("node_modules.js");

/// Configuration for [`LegacyJsHost`].
#[derive(Debug, Clone)]
pub struct HostConfig {
    pub platform: String,
    pub arch: String,
    pub argv: Vec<String>,
    pub env: HashMap<String, String>,
    pub headless: bool,
}

impl Default for HostConfig {
    fn default() -> Self {
        let mut env: HashMap<String, String> = std::env::vars().collect();
        env.entry("NODE_ENV".to_string())
            .or_insert_with(|| "production".to_string());
        #[cfg(feature = "target-win95")]
        env.insert("HAUS_OS_DPAPI_AVAILABLE".to_string(), "0".to_string());
        #[cfg(target_os = "windows")]
        ensure_windows_local_appdata(&mut env);
        Self {
            platform: if cfg!(target_os = "windows") {
                "win32"
            } else if cfg!(target_os = "macos") {
                "darwin"
            } else {
                "linux"
            }
            .to_string(),
            arch: if cfg!(target_arch = "x86") {
                "ia32"
            } else if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x64"
            }
            .to_string(),
            argv: std::env::args().collect(),
            env,
            headless: false,
        }
    }
}

#[derive(Serialize)]
struct JsProcessConfig<'a> {
    platform: &'a str,
    arch: &'a str,
    argv: &'a [String],
    env: &'a HashMap<String, String>,
    pid: u32,
}

/// Captured runtime logs & exit status from a [`LegacyJsHost`] session.
#[derive(Debug, Default)]
pub struct HostDiagnostics {
    pub logs: Vec<(String, String)>,
    pub exit_code: Option<i32>,
    pub uncaught_errors: Vec<String>,
}

/// Embedded QuickJS-NG host for the Haus GPUIX Desktop React application.
pub struct LegacyJsHost {
    rt: Runtime,
    ctx: Context,
    gpuix: Arc<Mutex<GpuixBridgeState>>,
    events_rx: Receiver<HostEvent>,
    net_rx: Receiver<NetEvent>,
    _net: Arc<NetEngine>,
    net_active_refs: Arc<AtomicUsize>,
    diagnostics: Arc<Mutex<HostDiagnostics>>,
    gc_requested: Arc<Mutex<bool>>,
}

impl LegacyJsHost {
    pub fn new(config: HostConfig) -> Result<Self> {
        let rt = Runtime::new().map_err(|e| anyhow!("Failed to create QuickJS-NG runtime: {e}"))?;
        #[cfg(feature = "target-win95")]
        {
            rt.set_max_stack_size(2 * 1024 * 1024);
            rt.set_memory_limit(64 * 1024 * 1024);
        }
        #[cfg(not(feature = "target-win95"))]
        {
            rt.set_max_stack_size(8 * 1024 * 1024);
            rt.set_memory_limit(512 * 1024 * 1024);
        }
        let ctx = Context::full(&rt).map_err(|e| anyhow!("Failed to create QuickJS-NG context: {e}"))?;

        let (events_tx, events_rx) = mpsc::channel::<HostEvent>();
        let (net_tx, net_rx) = mpsc::channel::<NetEvent>();
        let net = Arc::new(NetEngine::new(net_tx)?);
        let net_active_refs = Arc::new(AtomicUsize::new(0));
        let gpuix = Arc::new(Mutex::new(GpuixBridgeState::new(config.headless, events_tx)));
        let canvas = Arc::new(Mutex::new(CanvasStore::default()));
        let keyring = Arc::new(KeyringStore::new(config.headless));
        let diagnostics = Arc::new(Mutex::new(HostDiagnostics::default()));
        let gc_requested = Arc::new(Mutex::new(false));
        let started = Instant::now();

        let cfg_json = serde_json::to_string(&JsProcessConfig {
            platform: &config.platform,
            arch: &config.arch,
            argv: &config.argv,
            env: &config.env,
            pid: std::process::id(),
        })?;

        let gpuix_reg = gpuix.clone();
        let canvas_reg = canvas.clone();
        let keyring_reg = keyring.clone();
        let net_reg = net.clone();
        let net_refs_reg = net_active_refs.clone();
        let diag_reg = diagnostics.clone();
        let gc_reg = gc_requested.clone();

        ctx.with(|ctx| -> Result<()> {
            let globals = ctx.globals();
            let host_obj = Object::new(ctx.clone())?;
            let cfg_clone = cfg_json.clone();
            host_obj.set("configJson", Function::new(ctx.clone(), move || cfg_clone.clone())?)?;
            host_obj.set(
                "nowMs",
                Function::new(ctx.clone(), move || started.elapsed().as_secs_f64() * 1000.0)?,
            )?;
            let d_log = diag_reg.clone();
            host_obj.set(
                "log",
                Function::new(ctx.clone(), move |level: String, message: String| {
                    if level == "error" || level == "warn" {
                        eprintln!("[haus-legacy:{level}] {message}");
                    }
                    d_log.lock().unwrap().logs.push((level, message));
                })?,
            )?;
            let d_exit = diag_reg.clone();
            host_obj.set(
                "requestExit",
                Function::new(ctx.clone(), move |code: i32| {
                    d_exit.lock().unwrap().exit_code = Some(code);
                })?,
            )?;
            let gc_flag = gc_reg.clone();
            host_obj.set(
                "gc",
                Function::new(ctx.clone(), move || {
                    *gc_flag.lock().unwrap() = true;
                })?,
            )?;
            globals.set("__hausHost", host_obj)?;

            register_node_shims(&ctx, &globals)?;
            register_net_bridge(&ctx, &globals, net_reg, net_refs_reg)?;
            register_keyring_shim(&ctx, &globals, keyring_reg)?;
            register_canvas_shim(&ctx, &globals, canvas_reg)?;
            register_gpuix_bridge(&ctx, &globals, gpuix_reg)?;

            eval_script_checked(&ctx, "url_shim.js", URL_SHIM_JS)?;
            eval_script_checked(&ctx, "bootstrap.js", BOOTSTRAP_JS)?;
            eval_script_checked(&ctx, "intl_shim.js", INTL_SHIM_JS)?;
            eval_script_checked(&ctx, "gpuix_shim.js", GPUIX_SHIM_JS)?;
            eval_script_checked(&ctx, "net_modules.js", NET_MODULES_JS)?;
            eval_script_checked(&ctx, "dgram_dns_modules.js", DGRAM_DNS_MODULES_JS)?;
            eval_script_checked(&ctx, "http_modules.js", HTTP_MODULES_JS)?;
            eval_script_checked(&ctx, "fetch_shim.js", FETCH_SHIM_JS)?;
            eval_script_checked(&ctx, "node_modules.js", NODE_MODULES_JS)?;
            Ok(())
        })?;

        Ok(Self {
            rt,
            ctx,
            gpuix,
            events_rx,
            net_rx,
            _net: net,
            net_active_refs,
            diagnostics,
            gc_requested,
        })
    }

    /// Evaluates the bundled Haus JS application. If the bundle returns a Promise
    /// (top-level `await`), attaches a rejection handler to capture any errors.
    pub fn eval_bundle(&self, source: &str) -> Result<()> {
        let diag = self.diagnostics.clone();
        self.ctx.with(|ctx| -> Result<()> {
            let val: Value = ctx
                .eval(source.as_bytes().to_vec())
                .catch(&ctx)
                .map_err(|err| anyhow!("JS bundle evaluation failed: {err}"))?;
            if let Ok(promise) = Promise::from_value(val) {
                if let Some(obj) = promise.as_object() {
                    if let Ok(catch_fn) = obj.get::<_, Function>("catch") {
                        let on_reject = Function::new(ctx.clone(), move |err: Value| {
                            let msg = format_js_error(&err);
                            eprintln!("[haus-legacy:uncaught] {msg}");
                            diag.lock().unwrap().uncaught_errors.push(msg);
                        })?;
                        let _: Value =
                            catch_fn.call((rquickjs::function::This(obj.clone()), on_reject))?;
                    }
                }
            }
            drain_all_jobs(&ctx, &self.diagnostics);
            Ok(())
        })
    }

    /// Runs a single iteration of the JS event loop: incoming native events,
    /// microtasks, due timers, and optional GC. Returns `Ok(Some(wait_ms))`
    /// while the app should keep running, or `Ok(None)` when it should exit.
    pub fn step(&self) -> Result<Option<u64>> {
        self.step_with_pending(None)
    }

    fn step_with_pending(&self, first_event: Option<HostEvent>) -> Result<Option<u64>> {
        if self.diagnostics.lock().unwrap().exit_code.is_some() {
            return Ok(None);
        }

        let mut incoming = Vec::new();
        if let Some(ev) = first_event {
            incoming.push(ev);
        }
        while let Ok(ev) = self.events_rx.try_recv() {
            incoming.push(ev);
        }
        let mut net_incoming = Vec::new();
        while let Ok(ev) = self.net_rx.try_recv() {
            net_incoming.push(ev);
        }

        let next_wait = self.ctx.with(|ctx| -> Result<i64> {
            let globals = ctx.globals();
            for ev in incoming {
                match ev {
                    HostEvent::GpuixEvent {
                        renderer_id,
                        payload_json,
                    } => {
                        if let Ok(f) = globals.get::<_, Function>("__hausDispatchGpuixEvent") {
                            let _: Value = f
                                .call((renderer_id, payload_json))
                                .catch(&ctx)
                                .map_err(|e| anyhow!("GPUIX event callback threw: {e}"))?;
                        }
                    }
                    HostEvent::NotificationResponse {
                        renderer_id,
                        response_json,
                    } => {
                        if let Ok(f) =
                            globals.get::<_, Function>("__hausDispatchNotificationResponse")
                        {
                            let _: Value = f
                                .call((renderer_id, response_json))
                                .catch(&ctx)
                                .map_err(|e| anyhow!("Notification callback threw: {e}"))?;
                        }
                    }
                    HostEvent::PathPromptResult { request_id, result } => {
                        if let Ok(f) = globals.get::<_, Function>("__hausResolvePathPrompt") {
                            let (ok, payload) = match result {
                                Ok(paths) => (
                                    true,
                                    serde_json::to_string(&paths).unwrap_or_else(|_| "null".into()),
                                ),
                                Err(err) => (false, err),
                            };
                            let _: Value = f
                                .call((request_id, ok, payload))
                                .catch(&ctx)
                                .map_err(|e| anyhow!("PathPrompt resolver threw: {e}"))?;
                        }
                    }
                }
            }
            for nev in net_incoming {
                dispatch_net_event(&ctx, &globals, nev)?;
            }

            drain_all_jobs(&ctx, &self.diagnostics);

            let wait = if let Ok(tick_fn) = globals.get::<_, Function>("__hausTimerTick") {
                tick_fn
                    .call::<_, i64>(())
                    .catch(&ctx)
                    .map_err(|e| anyhow!("Timer callback threw: {e}"))?
            } else {
                -2
            };

            drain_all_jobs(&ctx, &self.diagnostics);
            Ok(wait)
        })?;

        if *self.gc_requested.lock().unwrap() {
            *self.gc_requested.lock().unwrap() = false;
            self.rt.run_gc();
        }

        if self.diagnostics.lock().unwrap().exit_code.is_some() {
            return Ok(None);
        }
        let has_net = self.net_active_refs.load(Ordering::Acquire) > 0;
        if next_wait == -2 && !self.rt.is_job_pending() && !has_net {
            return Ok(None);
        }
        let sleep_ms = if next_wait < 0 { 50 } else { next_wait.clamp(0, 50) as u64 };
        Ok(Some(sleep_ms))
    }

    /// Runs the event loop until `process.exit()` is invoked or no active timers remain.
    /// Blocks on `events_rx.recv_timeout` while idle so UI events wake in 0 ms without
    /// busy-polling on single-core Windows 95 / QEMU TCG guests.
    pub fn run_until_exit(&self) -> Result<i32> {
        let mut buffered: Option<HostEvent> = None;
        while let Some(wait_ms) = self.step_with_pending(buffered.take())? {
            if wait_ms > 0 {
                let cap = if self.net_active_refs.load(Ordering::Acquire) > 0 {
                    wait_ms.min(16)
                } else {
                    wait_ms.min(50)
                };
                if let Ok(ev) = self.events_rx.recv_timeout(Duration::from_millis(cap)) {
                    buffered = Some(ev);
                }
            }
        }
        Ok(self.diagnostics.lock().unwrap().exit_code.unwrap_or(0))
    }

    /// Runs bounded event loop ticks (for deterministic headless tests).
    pub fn run_steps(&self, max_steps: usize, sleep_ms: u64) -> Result<()> {
        for _ in 0..max_steps {
            match self.step()? {
                None => break,
                Some(wait) => {
                    if sleep_ms > 0 && wait > 0 {
                        std::thread::sleep(Duration::from_millis(sleep_ms.min(wait)));
                    }
                }
            }
        }
        Ok(())
    }

    pub fn latest_renderer(&self) -> Option<Arc<EmbeddedGpuixRenderer>> {
        self.gpuix.lock().unwrap().latest_renderer()
    }

    pub fn diagnostics(&self) -> Arc<Mutex<HostDiagnostics>> {
        self.diagnostics.clone()
    }
}

fn eval_script_checked<'js>(ctx: &Ctx<'js>, name: &str, source: &str) -> Result<()> {
    ctx.eval::<(), _>(source.as_bytes().to_vec())
        .catch(ctx)
        .map_err(|err| anyhow!("Failed evaluating {name}: {err}"))
}

fn drain_all_jobs<'js>(ctx: &Ctx<'js>, diagnostics: &Arc<Mutex<HostDiagnostics>>) {
    loop {
        match ctx.drain_jobs() {
            Ok(()) => break,
            Err(err) => {
                let msg = format!("{err:?}");
                eprintln!("[haus-legacy:job-error] {msg}");
                diagnostics.lock().unwrap().uncaught_errors.push(msg);
            }
        }
    }
}

fn format_js_error<'js>(err: &Value<'js>) -> String {
    if let Some(obj) = err.as_object() {
        let name: String = obj.get("name").unwrap_or_else(|_| "Error".to_string());
        let message: String = obj.get("message").unwrap_or_default();
        let stack: String = obj.get("stack").unwrap_or_default();
        return if stack.is_empty() {
            format!("{name}: {message}")
        } else {
            format!("{name}: {message}\n{stack}")
        };
    }
    format!("{err:?}")
}

#[cfg(target_os = "windows")]
fn ensure_windows_local_appdata(env: &mut HashMap<String, String>) {
    if env.get("LOCALAPPDATA").is_some_and(|v| !v.is_empty()) {
        return;
    }
    #[cfg(feature = "target-win95")]
    let resolved = crate::win95::resolve_win95_appdata_dir();
    #[cfg(not(feature = "target-win95"))]
    let resolved = crate::win2k::resolve_win32_local_appdata();
    let text = resolved.to_string_lossy().into_owned();
    if !text.is_empty() {
        env.insert("LOCALAPPDATA".to_string(), text.clone());
        env.entry("APPDATA".to_string()).or_insert(text);
    }
}

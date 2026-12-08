/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Asynchronous `node:child_process` (`spawn` / `execFile`) runner with XP-safe
//! native Win32 fallback intercepts for `SaveFileDialog` and Win32 Clipboard.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::runtime::Handle;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};

use super::NetEvent;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildSpawnSpec {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

#[derive(Debug)]
pub enum ChildCommand {
    StdinWrite(Vec<u8>),
    StdinEnd,
    Kill,
}

fn is_powershell_command(command: &str) -> bool {
    let lower = command.trim().to_ascii_lowercase();
    lower == "powershell"
        || lower == "powershell.exe"
        || lower.ends_with("\\powershell.exe")
}

#[cfg(target_os = "windows")]
fn try_legacy_powershell_intercept(
    id: u32,
    spec: &ChildSpawnSpec,
    stdin_buf: &[u8],
    events_tx: &Sender<NetEvent>,
) -> bool {
    use std::path::Path;
    if !is_powershell_command(&spec.command) {
        return false;
    }
    let joined = spec.args.join(" ");
    if joined.contains("SaveFileDialog") {
        let title = spec.env.get("HAUS_DIALOG_TITLE").map(String::as_str);
        let dir = spec
            .env
            .get("HAUS_DIALOG_DIR")
            .map(String::as_str)
            .unwrap_or(".");
        let file = spec.env.get("HAUS_DIALOG_FILE").map(String::as_str);
        let filter = spec.env.get("HAUS_DIALOG_FILTER").map(String::as_str);
        match gpui_windows_legacy::win32::native_save_file_dialog(
            Path::new(dir),
            file,
            title,
            filter,
        ) {
            Ok(Some(selected)) => {
                let mut text = selected.to_string_lossy().into_owned();
                text.push('\n');
                let _ = events_tx.send(NetEvent::ChildStdout {
                    id,
                    data: text.into_bytes(),
                });
                let _ = events_tx.send(NetEvent::ChildExit { id, code: 0 });
            }
            _ => {
                let _ = events_tx.send(NetEvent::ChildExit { id, code: 1 });
            }
        }
        return true;
    }
    if joined.contains("Set-Clipboard") {
        let text = String::from_utf8_lossy(stdin_buf);
        gpui_windows_legacy::win32::native_write_clipboard_text(&text);
        let _ = events_tx.send(NetEvent::ChildExit { id, code: 0 });
        return true;
    }
    if joined.contains("Get-Clipboard") {
        if let Some(text) = gpui_windows_legacy::win32::native_read_clipboard_text() {
            let _ = events_tx.send(NetEvent::ChildStdout {
                id,
                data: text.into_bytes(),
            });
        }
        let _ = events_tx.send(NetEvent::ChildExit { id, code: 0 });
        return true;
    }
    false
}

#[cfg(not(target_os = "windows"))]
fn try_legacy_powershell_intercept(
    _id: u32,
    _spec: &ChildSpawnSpec,
    _stdin_buf: &[u8],
    _events_tx: &Sender<NetEvent>,
) -> bool {
    false
}

pub fn spawn_child_process(
    handle: &Handle,
    id: u32,
    spec: ChildSpawnSpec,
    mut cmd_rx: UnboundedReceiver<ChildCommand>,
    registry: Arc<Mutex<HashMap<u32, UnboundedSender<ChildCommand>>>>,
    events_tx: Sender<NetEvent>,
) {
    handle.spawn(async move {
        if is_powershell_command(&spec.command) {
            let mut stdin_bytes = Vec::new();
            let mut killed = false;
            let joined = spec.args.join(" ");
            if joined.contains("Set-Clipboard") {
                while let Some(cmd) = cmd_rx.recv().await {
                    match cmd {
                        ChildCommand::StdinWrite(b) => stdin_bytes.extend_from_slice(&b),
                        ChildCommand::StdinEnd => break,
                        ChildCommand::Kill => {
                            killed = true;
                            break;
                        }
                    }
                }
            }
            if !killed && try_legacy_powershell_intercept(id, &spec, &stdin_bytes, &events_tx) {
                registry.lock().unwrap().remove(&id);
                return;
            }
        }

        let mut command = Command::new(&spec.command);
        command
            .args(&spec.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if !spec.env.is_empty() {
            command.envs(&spec.env);
        }
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match command.spawn() {
            Ok(c) => c,
            Err(err) => {
                registry.lock().unwrap().remove(&id);
                let _ = events_tx.send(NetEvent::ChildError {
                    id,
                    message: format!("Failed to spawn `{}`: {err}", spec.command),
                });
                let _ = events_tx.send(NetEvent::ChildExit { id, code: -1 });
                return;
            }
        };

        let mut stdin = child.stdin.take();
        let mut stdout = child.stdout.take();
        let mut stderr = child.stderr.take();
        let mut out_buf = [0u8; 8192];
        let mut err_buf = [0u8; 8192];
        let mut out_done = stdout.is_none();
        let mut err_done = stderr.is_none();

        loop {
            if out_done && err_done {
                break;
            }
            tokio::select! {
                res = async {
                    match stdout.as_mut() {
                        Some(s) => s.read(&mut out_buf).await,
                        None => Ok(0),
                    }
                }, if !out_done => {
                    match res {
                        Ok(0) | Err(_) => out_done = true,
                        Ok(n) => {
                            let _ = events_tx.send(NetEvent::ChildStdout {
                                id,
                                data: out_buf[..n].to_vec(),
                            });
                        }
                    }
                }
                res = async {
                    match stderr.as_mut() {
                        Some(s) => s.read(&mut err_buf).await,
                        None => Ok(0),
                    }
                }, if !err_done => {
                    match res {
                        Ok(0) | Err(_) => err_done = true,
                        Ok(n) => {
                            let _ = events_tx.send(NetEvent::ChildStderr {
                                id,
                                data: err_buf[..n].to_vec(),
                            });
                        }
                    }
                }
                cmd = cmd_rx.recv() => {
                    match cmd {
                        Some(ChildCommand::StdinWrite(b)) => {
                            if let Some(s) = stdin.as_mut() {
                                let _ = s.write_all(&b).await;
                            }
                        }
                        Some(ChildCommand::StdinEnd) => {
                            stdin = None;
                        }
                        Some(ChildCommand::Kill) => {
                            let _ = child.kill().await;
                            break;
                        }
                        None => {
                            stdin = None;
                        }
                    }
                }
            }
        }

        let status = child.wait().await;
        registry.lock().unwrap().remove(&id);
        let code = status.ok().and_then(|s| s.code()).unwrap_or(-1);
        let _ = events_tx.send(NetEvent::ChildExit { id, code });
    });
}

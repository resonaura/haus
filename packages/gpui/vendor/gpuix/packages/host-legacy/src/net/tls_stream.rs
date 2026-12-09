/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Asynchronous Tokio TCP & Rustls (`TLSv1.3` + `X25519MLKEM768`) socket
//! engine backing `node:net`, `node:tls`, `node:http`, `node:https`, and `ws`.

use std::collections::HashMap;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::runtime::Handle;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::sync::mpsc::UnboundedSender;
use tokio_rustls::TlsConnector;

use super::tls_config::{
    TlsConnectOpts, TlsPeerInfo, build_peer_info_from_state, build_tls_client_config,
    resolve_server_name,
};
use super::{NetEvent, SocketCommand};

trait TcpStreamControls {
    fn apply_no_delay(&self, enabled: bool);
}

impl TcpStreamControls for TcpStream {
    fn apply_no_delay(&self, enabled: bool) {
        let _ = self.set_nodelay(enabled);
    }
}

impl TcpStreamControls for tokio_rustls::client::TlsStream<TcpStream> {
    fn apply_no_delay(&self, enabled: bool) {
        let _ = self.get_ref().0.set_nodelay(enabled);
    }
}

fn build_peer_info<IO>(stream: &tokio_rustls::client::TlsStream<IO>, authorized: bool) -> TlsPeerInfo {
    let (_, conn) = stream.get_ref();
    build_peer_info_from_state(conn, authorized)
}

pub fn spawn_tcp_socket(
    handle: &Handle,
    id: u32,
    host: String,
    port: u16,
    no_delay: bool,
    cmd_rx: UnboundedReceiver<SocketCommand>,
    registry: Arc<Mutex<HashMap<u32, UnboundedSender<SocketCommand>>>>,
    events_tx: Sender<NetEvent>,
) {
    handle.spawn(async move {
        let target = format!("{host}:{port}");
        match TcpStream::connect(&target).await {
            Ok(stream) => {
                stream.apply_no_delay(no_delay);
                let local = stream.local_addr().ok();
                let peer = stream.peer_addr().ok();
                let _ = events_tx.send(NetEvent::TcpConnected {
                    id,
                    local_address: local.map_or_else(String::new, |a| a.ip().to_string()),
                    local_port: local.map_or(0, |a| a.port()),
                    remote_address: peer.map_or(host, |a| a.ip().to_string()),
                    remote_port: peer.map_or(port, |a| a.port()),
                });
                let had_error = run_stream_loop(id, stream, cmd_rx, &events_tx).await;
                registry.lock().unwrap().remove(&id);
                let _ = events_tx.send(NetEvent::SocketClose { id, had_error });
            }
            Err(err) => {
                registry.lock().unwrap().remove(&id);
                let _ = events_tx.send(NetEvent::SocketError {
                    id,
                    message: format!("TCP connect to {target} failed: {err}"),
                });
                let _ = events_tx.send(NetEvent::SocketClose {
                    id,
                    had_error: true,
                });
            }
        }
    });
}

pub fn spawn_tls_socket(
    handle: &Handle,
    id: u32,
    opts: TlsConnectOpts,
    cmd_rx: UnboundedReceiver<SocketCommand>,
    registry: Arc<Mutex<HashMap<u32, UnboundedSender<SocketCommand>>>>,
    events_tx: Sender<NetEvent>,
) {
    handle.spawn(async move {
        let config = match build_tls_client_config(&opts) {
            Ok(cfg) => Arc::new(cfg),
            Err(message) => {
                registry.lock().unwrap().remove(&id);
                let _ = events_tx.send(NetEvent::SocketError { id, message });
                let _ = events_tx.send(NetEvent::SocketClose {
                    id,
                    had_error: true,
                });
                return;
            }
        };
        let server_name = match resolve_server_name(&opts) {
            Ok(name) => name,
            Err(message) => {
                registry.lock().unwrap().remove(&id);
                let _ = events_tx.send(NetEvent::SocketError { id, message });
                let _ = events_tx.send(NetEvent::SocketClose {
                    id,
                    had_error: true,
                });
                return;
            }
        };

        let target = format!("{}:{}", opts.host, opts.port);
        let tcp = match TcpStream::connect(&target).await {
            Ok(s) => s,
            Err(err) => {
                registry.lock().unwrap().remove(&id);
                let _ = events_tx.send(NetEvent::SocketError {
                    id,
                    message: format!("TLS TCP connect to {target} failed: {err}"),
                });
                let _ = events_tx.send(NetEvent::SocketClose {
                    id,
                    had_error: true,
                });
                return;
            }
        };
        tcp.apply_no_delay(opts.no_delay);
        let local = tcp.local_addr().ok();
        let peer = tcp.peer_addr().ok();

        let connector = TlsConnector::from(config);
        match connector.connect(server_name, tcp).await {
            Ok(tls_stream) => {
                let info = build_peer_info(&tls_stream, opts.reject_unauthorized);
                let _ = events_tx.send(NetEvent::TlsConnected {
                    id,
                    info,
                    local_address: local.map_or_else(String::new, |a| a.ip().to_string()),
                    local_port: local.map_or(0, |a| a.port()),
                    remote_address: peer.map_or(opts.host.clone(), |a| a.ip().to_string()),
                    remote_port: peer.map_or(opts.port, |a| a.port()),
                });
                let had_error = run_stream_loop(id, tls_stream, cmd_rx, &events_tx).await;
                registry.lock().unwrap().remove(&id);
                let _ = events_tx.send(NetEvent::SocketClose { id, had_error });
            }
            Err(err) => {
                registry.lock().unwrap().remove(&id);
                let _ = events_tx.send(NetEvent::SocketError {
                    id,
                    message: format!("TLS handshake to {target} failed: {err}"),
                });
                let _ = events_tx.send(NetEvent::SocketClose {
                    id,
                    had_error: true,
                });
            }
        }
    });
}

async fn run_stream_loop<S>(
    id: u32,
    mut stream: S,
    mut cmd_rx: UnboundedReceiver<SocketCommand>,
    events_tx: &Sender<NetEvent>,
) -> bool
where
    S: AsyncRead + AsyncWrite + TcpStreamControls + Unpin,
{
    let mut buf = vec![0u8; 32 * 1024];
    let mut write_closed = false;
    let mut had_error = false;

    loop {
        tokio::select! {
            read_res = stream.read(&mut buf) => {
                match read_res {
                    Ok(0) => {
                        let _ = events_tx.send(NetEvent::SocketEnd { id });
                        break;
                    }
                    Ok(n) => {
                        let _ = events_tx.send(NetEvent::SocketData {
                            id,
                            data: buf[..n].to_vec(),
                        });
                    }
                    Err(err) => {
                        had_error = true;
                        let _ = events_tx.send(NetEvent::SocketError {
                            id,
                            message: err.to_string(),
                        });
                        break;
                    }
                }
            }
            cmd = cmd_rx.recv() => {
                match cmd {
                    Some(SocketCommand::Write(bytes)) if !write_closed => {
                        if let Err(err) = stream.write_all(&bytes).await {
                            had_error = true;
                            let _ = events_tx.send(NetEvent::SocketError {
                                id,
                                message: err.to_string(),
                            });
                            break;
                        }
                    }
                    Some(SocketCommand::Write(_)) => {}
                    Some(SocketCommand::End) => {
                        write_closed = true;
                        let _ = stream.shutdown().await;
                    }
                    Some(SocketCommand::Destroy) | None => {
                        let _ = stream.shutdown().await;
                        break;
                    }
                    Some(SocketCommand::SetNoDelay(v)) => stream.apply_no_delay(v),
                    Some(SocketCommand::SetKeepAlive(_)) => {}
                }
            }
        }
    }
    had_error
}

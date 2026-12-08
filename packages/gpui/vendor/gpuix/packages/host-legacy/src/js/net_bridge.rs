/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! QuickJS-NG bindings exposing [`NetEngine`] (`__hausNet`) and pumping async
//! [`NetEvent`] notifications into JS callbacks during [`LegacyJsHost::step`].

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use rquickjs::{CatchResultExt, Ctx, Function, Object, Result as JsResult, TypedArray, Value};
use serde_json::json;

use crate::net::dgram_dns::UdpCommand;
use crate::net::proc_async::{ChildCommand, ChildSpawnSpec};
use crate::net::tls_stream::TlsConnectOpts;
use crate::net::{NetEngine, NetEvent, SocketCommand};

fn copy_typed_bytes(arr: TypedArray<'_, u8>) -> Vec<u8> {
    unsafe { arr.as_bytes().map(|s| s.to_vec()).unwrap_or_default() }
}

pub fn register_net_bridge<'js>(
    ctx: &Ctx<'js>,
    globals: &Object<'js>,
    net: Arc<NetEngine>,
    active_refs: Arc<AtomicUsize>,
) -> JsResult<()> {
    let net_obj = Object::new(ctx.clone())?;

    let n = net.clone();
    net_obj.set(
        "tcpConnect",
        Function::new(ctx.clone(), move |host: String, port: u16, no_delay: bool| {
            n.tcp_connect(host, port, no_delay)
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "tlsConnect",
        Function::new(ctx.clone(), move |opts_json: String| -> JsResult<u32> {
            let opts: TlsConnectOpts = serde_json::from_str(&opts_json)
                .map_err(|e| rquickjs::Error::new_from_js_message("tls", "connect", e.to_string()))?;
            Ok(n.tls_connect(opts))
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "socketWrite",
        Function::new(ctx.clone(), move |id: u32, data: TypedArray<'_, u8>| -> bool {
            n.socket_send(id, SocketCommand::Write(copy_typed_bytes(data)))
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "socketEnd",
        Function::new(ctx.clone(), move |id: u32| -> bool {
            n.socket_send(id, SocketCommand::End)
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "socketDestroy",
        Function::new(ctx.clone(), move |id: u32| -> bool {
            n.socket_send(id, SocketCommand::Destroy)
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "socketSetNoDelay",
        Function::new(ctx.clone(), move |id: u32, enabled: bool| -> bool {
            n.socket_send(id, SocketCommand::SetNoDelay(enabled))
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "socketSetKeepAlive",
        Function::new(ctx.clone(), move |id: u32, enabled: bool| -> bool {
            n.socket_send(id, SocketCommand::SetKeepAlive(enabled))
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "udpCreate",
        Function::new(ctx.clone(), move |reuse_addr: bool| -> u32 {
            n.udp_create(reuse_addr)
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "udpBind",
        Function::new(ctx.clone(), move |id: u32, port: u16, address: String| -> bool {
            n.udp_send_cmd(id, UdpCommand::Bind { address, port })
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "udpSend",
        Function::new(
            ctx.clone(),
            move |id: u32, data: TypedArray<'_, u8>, port: u16, address: String| -> bool {
                n.udp_send_cmd(
                    id,
                    UdpCommand::Send {
                        data: copy_typed_bytes(data),
                        address,
                        port,
                    },
                )
            },
        )?,
    )?;

    let n = net.clone();
    net_obj.set(
        "udpAddMembership",
        Function::new(
            ctx.clone(),
            move |id: u32, multicast: String, iface: Option<String>| -> bool {
                n.udp_send_cmd(
                    id,
                    UdpCommand::AddMembership {
                        multicast,
                        interface: iface,
                    },
                )
            },
        )?,
    )?;

    let n = net.clone();
    net_obj.set(
        "udpDropMembership",
        Function::new(
            ctx.clone(),
            move |id: u32, multicast: String, iface: Option<String>| -> bool {
                n.udp_send_cmd(
                    id,
                    UdpCommand::DropMembership {
                        multicast,
                        interface: iface,
                    },
                )
            },
        )?,
    )?;

    let n = net.clone();
    net_obj.set(
        "udpSetMulticastTtl",
        Function::new(ctx.clone(), move |id: u32, ttl: u32| -> bool {
            n.udp_send_cmd(id, UdpCommand::SetMulticastTtl(ttl))
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "udpSetMulticastLoopback",
        Function::new(ctx.clone(), move |id: u32, enabled: bool| -> bool {
            n.udp_send_cmd(id, UdpCommand::SetMulticastLoopback(enabled))
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "udpClose",
        Function::new(ctx.clone(), move |id: u32| -> bool {
            n.udp_send_cmd(id, UdpCommand::Close)
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "dnsLookup",
        Function::new(ctx.clone(), move |hostname: String, family: u8| -> u32 {
            n.dns_lookup(hostname, family)
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "childSpawn",
        Function::new(ctx.clone(), move |spec_json: String| -> JsResult<u32> {
            let spec: ChildSpawnSpec = serde_json::from_str(&spec_json)
                .map_err(|e| rquickjs::Error::new_from_js_message("child_process", "spawn", e.to_string()))?;
            Ok(n.spawn_child(spec))
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "childStdinWrite",
        Function::new(ctx.clone(), move |id: u32, data: TypedArray<'_, u8>| -> bool {
            n.child_send(id, ChildCommand::StdinWrite(copy_typed_bytes(data)))
        })?,
    )?;

    let n = net.clone();
    net_obj.set(
        "childStdinEnd",
        Function::new(ctx.clone(), move |id: u32| -> bool {
            n.child_send(id, ChildCommand::StdinEnd)
        })?,
    )?;

    let n = net;
    net_obj.set(
        "childKill",
        Function::new(ctx.clone(), move |id: u32| -> bool {
            n.child_send(id, ChildCommand::Kill)
        })?,
    )?;

    net_obj.set(
        "setActiveRefCount",
        Function::new(ctx.clone(), move |count: u32| {
            active_refs.store(count as usize, Ordering::Release);
        })?,
    )?;

    globals.set("__hausNet", net_obj)?;
    Ok(())
}

/// Dispatches a single [`NetEvent`] into JS `__hausDispatchNetEvent`.
pub fn dispatch_net_event<'js>(
    ctx: &Ctx<'js>,
    globals: &Object<'js>,
    event: NetEvent,
) -> anyhow::Result<()> {
    let Ok(handler) = globals.get::<_, Function>("__hausDispatchNetEvent") else {
        return Ok(());
    };
    let (meta_json, payload): (String, Option<Vec<u8>>) = match event {
        NetEvent::TcpConnected {
            id,
            local_address,
            local_port,
            remote_address,
            remote_port,
        } => (
            json!({
                "kind": "tcpConnect",
                "id": id,
                "localAddress": local_address,
                "localPort": local_port,
                "remoteAddress": remote_address,
                "remotePort": remote_port,
            })
            .to_string(),
            None,
        ),
        NetEvent::TlsConnected {
            id,
            info,
            local_address,
            local_port,
            remote_address,
            remote_port,
        } => (
            json!({
                "kind": "tlsConnect",
                "id": id,
                "info": info,
                "localAddress": local_address,
                "localPort": local_port,
                "remoteAddress": remote_address,
                "remotePort": remote_port,
            })
            .to_string(),
            None,
        ),
        NetEvent::SocketData { id, data } => {
            (json!({ "kind": "data", "id": id }).to_string(), Some(data))
        }
        NetEvent::SocketEnd { id } => (json!({ "kind": "end", "id": id }).to_string(), None),
        NetEvent::SocketError { id, message } => (
            json!({ "kind": "error", "id": id, "message": message }).to_string(),
            None,
        ),
        NetEvent::SocketClose { id, had_error } => (
            json!({ "kind": "close", "id": id, "hadError": had_error }).to_string(),
            None,
        ),
        NetEvent::UdpListening { id, address, port } => (
            json!({ "kind": "udpListening", "id": id, "address": address, "port": port }).to_string(),
            None,
        ),
        NetEvent::UdpMessage {
            id,
            data,
            address,
            port,
        } => (
            json!({ "kind": "udpMessage", "id": id, "address": address, "port": port }).to_string(),
            Some(data),
        ),
        NetEvent::UdpError { id, message } => (
            json!({ "kind": "udpError", "id": id, "message": message }).to_string(),
            None,
        ),
        NetEvent::UdpClose { id } => (json!({ "kind": "udpClose", "id": id }).to_string(), None),
        NetEvent::DnsLookup { req_id, result } => {
            let meta = match result {
                Ok(addrs) => json!({ "kind": "dns", "reqId": req_id, "ok": true, "addrs": addrs }),
                Err(msg) => json!({ "kind": "dns", "reqId": req_id, "ok": false, "error": msg }),
            };
            (meta.to_string(), None)
        }
        NetEvent::ChildStdout { id, data } => (
            json!({ "kind": "childStdout", "id": id }).to_string(),
            Some(data),
        ),
        NetEvent::ChildStderr { id, data } => (
            json!({ "kind": "childStderr", "id": id }).to_string(),
            Some(data),
        ),
        NetEvent::ChildExit { id, code } => (
            json!({ "kind": "childExit", "id": id, "code": code }).to_string(),
            None,
        ),
        NetEvent::ChildError { id, message } => (
            json!({ "kind": "childError", "id": id, "message": message }).to_string(),
            None,
        ),
    };

    if let Some(bytes) = payload {
        let ta = TypedArray::new_copy(ctx.clone(), bytes)
            .map_err(|e| anyhow::anyhow!("TypedArray allocation failed: {e}"))?;
        let _: Value = handler
            .call((meta_json, ta))
            .catch(ctx)
            .map_err(|e| anyhow::anyhow!("Net event handler threw: {e}"))?;
    } else {
        let _: Value = handler
            .call((meta_json, Value::new_null(ctx.clone())))
            .catch(ctx)
            .map_err(|e| anyhow::anyhow!("Net event handler threw: {e}"))?;
    }
    Ok(())
}

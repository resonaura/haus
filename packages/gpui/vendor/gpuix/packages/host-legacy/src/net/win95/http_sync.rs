/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Synchronous HTTP/1.1 (`httparse`) and RFC 6455 WebSocket clients over
//! [`Win95TcpStream`] + `rustls::StreamOwned<ClientConnection, Win95TcpStream>`
//! (zero Tokio / IOCP / `reqwest_client`).

use std::io::{self, Read, Write};
use std::net::IpAddr;
use std::sync::Arc;

use anyhow::{Result, anyhow};
use aws_lc_rs::digest::{self, SHA1_FOR_LEGACY_USE_ONLY};
use base64::Engine as _;
use futures::AsyncReadExt as _;
use futures::future::BoxFuture;
use http_client::http::{HeaderValue, Request, Response, StatusCode};
use http_client::{AsyncBody, HttpClient};
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, ClientConnection, StreamOwned};
use url::Url;

use crate::tls::build_public_webpki_client_config;

use super::wsock::Win95TcpStream;

/// Synchronous WinSock 1.1 + `rustls::StreamOwned` stream (plain TCP or TLS 1.3).
pub enum Win95Transport {
    Plain(Win95TcpStream),
    Tls(Box<StreamOwned<ClientConnection, Win95TcpStream>>),
}

impl Read for Win95Transport {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Plain(s) => s.read(buf),
            Self::Tls(s) => s.read(buf),
        }
    }
}

impl Write for Win95Transport {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self {
            Self::Plain(s) => s.write(buf),
            Self::Tls(s) => s.write(buf),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Self::Plain(s) => s.flush(),
            Self::Tls(s) => s.flush(),
        }
    }
}

fn parse_server_name(host: &str) -> Result<ServerName<'static>> {
    let clean = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = clean.parse::<IpAddr>() {
        return Ok(ServerName::IpAddress(ip.into()));
    }
    ServerName::try_from(clean.to_string()).map_err(|_| anyhow!("Invalid TLS host `{host}`"))
}

pub fn connect_transport(
    host: &str,
    port: u16,
    use_tls: bool,
    tls_config: Option<Arc<ClientConfig>>,
) -> Result<Win95Transport> {
    let sock = Win95TcpStream::connect(host, port)?;
    let _ = sock.set_nodelay(true);
    if !use_tls {
        return Ok(Win95Transport::Plain(sock));
    }
    let cfg = tls_config.unwrap_or_else(|| Arc::new(build_public_webpki_client_config()));
    let conn = ClientConnection::new(cfg, parse_server_name(host)?)?;
    let mut tls = StreamOwned::new(conn, sock);
    while tls.conn.is_handshaking() {
        tls.conn.complete_io(&mut tls.sock)?;
    }
    Ok(Win95Transport::Tls(Box::new(tls)))
}

/// Lightweight HTTP/1.1 response returned by [`Win95HttpClient`].
#[derive(Debug, Clone)]
pub struct Win95HttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// Synchronous HTTP/1.1 client implementing [`http_client::HttpClient`] for GPUI
/// `<img src="https://...">` and `updater.rs` without `tokio` or `reqwest`.
pub struct Win95HttpClient {
    tls_config: Arc<ClientConfig>,
    user_agent: HeaderValue,
}

impl Win95HttpClient {
    pub fn new() -> Self {
        Self::with_tls_config(Arc::new(build_public_webpki_client_config()))
    }

    pub fn with_tls_config(tls_config: Arc<ClientConfig>) -> Self {
        Self {
            tls_config,
            user_agent: HeaderValue::from_static("Haus-Desktop-Win95/0.1"),
        }
    }

    pub fn request_sync(
        &self,
        method: &str,
        url_str: &str,
        extra_headers: &[(String, String)],
        body: &[u8],
    ) -> Result<Win95HttpResponse> {
        let mut current = Url::parse(url_str)?;
        for _redirects in 0..5 {
            let use_tls = match current.scheme() {
                "https" => true,
                "http" => false,
                other => return Err(anyhow!("Unsupported HTTP scheme `{other}`")),
            };
            let host = current
                .host_str()
                .ok_or_else(|| anyhow!("URL missing host: {current}"))?;
            let port = current.port_or_known_default().unwrap_or(if use_tls { 443 } else { 80 });
            let path = match current.query() {
                Some(q) => format!("{}?{q}", current.path()),
                None => current.path().to_string(),
            };
            let host_header = if current.port().is_some() {
                format!("{host}:{port}")
            } else {
                host.to_string()
            };

            let mut stream = connect_transport(host, port, use_tls, Some(self.tls_config.clone()))?;
            let mut req_head = format!(
                "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nUser-Agent: {}\r\nConnection: close\r\n",
                self.user_agent.to_str().unwrap_or("Haus-Win95")
            );
            for (k, v) in extra_headers {
                if !k.eq_ignore_ascii_case("host") && !k.eq_ignore_ascii_case("connection") {
                    req_head.push_str(&format!("{k}: {v}\r\n"));
                }
            }
            if !body.is_empty() {
                req_head.push_str(&format!("Content-Length: {}\r\n", body.len()));
            }
            req_head.push_str("\r\n");
            stream.write_all(req_head.as_bytes())?;
            if !body.is_empty() {
                stream.write_all(body)?;
            }
            stream.flush()?;

            let resp = read_http1_response(&mut stream)?;
            if matches!(resp.status, 301 | 302 | 303 | 307 | 308) {
                if let Some((_, loc)) = resp
                    .headers
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case("location"))
                {
                    current = current.join(loc)?;
                    continue;
                }
            }
            return Ok(resp);
        }
        Err(anyhow!("Too many HTTP redirects"))
    }
}

impl Default for Win95HttpClient {
    fn default() -> Self {
        Self::new()
    }
}

impl HttpClient for Win95HttpClient {
    fn send(
        &self,
        req: Request<AsyncBody>,
    ) -> BoxFuture<'static, anyhow::Result<Response<AsyncBody>>> {
        let tls_config = self.tls_config.clone();
        let ua = self.user_agent.clone();
        Box::pin(async move {
            let (parts, mut body) = req.into_parts();
            let mut body_bytes = Vec::new();
            body.read_to_end(&mut body_bytes).await?;
            let headers: Vec<(String, String)> = parts
                .headers
                .iter()
                .filter_map(|(k, v)| v.to_str().ok().map(|vs| (k.as_str().to_string(), vs.to_string())))
                .collect();
            let method = parts.method.as_str().to_string();
            let uri = parts.uri.to_string();
            let client = Win95HttpClient {
                tls_config,
                user_agent: ua,
            };
            let res = client.request_sync(&method, &uri, &headers, &body_bytes)?;
            let mut builder = Response::builder().status(StatusCode::from_u16(res.status)?);
            for (k, v) in res.headers {
                if let Ok(hv) = HeaderValue::from_str(&v) {
                    builder = builder.header(k, hv);
                }
            }
            Ok(builder.body(AsyncBody::from(res.body))?)
        })
    }

    fn user_agent(&self) -> Option<&HeaderValue> {
        Some(&self.user_agent)
    }

    fn proxy(&self) -> Option<&Url> {
        None
    }
}

fn read_http1_response<R: Read>(reader: &mut R) -> Result<Win95HttpResponse> {
    let mut raw = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        let n = reader.read(&mut chunk)?;
        if n == 0 {
            return Err(anyhow!("Unexpected EOF reading HTTP headers"));
        }
        raw.extend_from_slice(&chunk[..n]);
        if raw.len() > 64 * 1024 {
            return Err(anyhow!("HTTP response headers exceeded 64 KiB"));
        }
    };

    let mut header_slots = [httparse::EMPTY_HEADER; 64];
    let mut parsed = httparse::Response::new(&mut header_slots);
    match parsed.parse(&raw[..header_end])? {
        httparse::Status::Complete(_) => {}
        httparse::Status::Partial => return Err(anyhow!("Incomplete HTTP/1.1 response headers")),
    }
    let status = parsed.code.unwrap_or(500);
    let mut headers = Vec::new();
    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;
    for h in parsed.headers.iter() {
        let name = h.name.to_string();
        let val = String::from_utf8_lossy(h.value).trim().to_string();
        if name.eq_ignore_ascii_case("content-length") {
            content_length = val.parse().ok();
        } else if name.eq_ignore_ascii_case("transfer-encoding")
            && val.to_ascii_lowercase().contains("chunked")
        {
            is_chunked = true;
        }
        headers.push((name, val));
    }

    let mut body = raw[header_end..].to_vec();
    if is_chunked {
        while !body.ends_with(b"0\r\n\r\n") {
            let n = reader.read(&mut chunk)?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..n]);
        }
        body = decode_chunked(&body)?;
    } else if let Some(len) = content_length {
        while body.len() < len {
            let n = reader.read(&mut chunk)?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..n]);
        }
        body.truncate(len);
    } else {
        loop {
            let n = reader.read(&mut chunk)?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..n]);
        }
    }

    Ok(Win95HttpResponse {
        status,
        headers,
        body,
    })
}

fn decode_chunked(mut data: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let Some(pos) = data.windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let size_str = std::str::from_utf8(&data[..pos])?.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_str, 16)?;
        data = &data[pos + 2..];
        if size == 0 {
            break;
        }
        if data.len() < size {
            out.extend_from_slice(data);
            break;
        }
        out.extend_from_slice(&data[..size]);
        data = &data[size..];
        if data.starts_with(b"\r\n") {
            data = &data[2..];
        }
    }
    Ok(out)
}

/// Synchronous RFC 6455 WebSocket frame message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Win95WsMessage {
    Text(String),
    Binary(Vec<u8>),
    Close,
}

/// Synchronous RFC 6455 WebSocket client over [`Win95Transport`] (`rustls::StreamOwned` or plain TCP).
pub struct Win95WebSocketClient {
    stream: Win95Transport,
    mask_counter: u32,
}

impl Win95WebSocketClient {
    pub fn connect(url_str: &str, tls_config: Option<Arc<ClientConfig>>) -> Result<Self> {
        let parsed = Url::parse(url_str)?;
        let use_tls = match parsed.scheme() {
            "wss" | "https" => true,
            "ws" | "http" => false,
            other => return Err(anyhow!("Unsupported WebSocket scheme `{other}`")),
        };
        let host = parsed.host_str().ok_or_else(|| anyhow!("WS URL missing host"))?;
        let port = parsed.port_or_known_default().unwrap_or(if use_tls { 443 } else { 80 });
        let path = match parsed.query() {
            Some(q) => format!("{}?{q}", parsed.path()),
            None => parsed.path().to_string(),
        };

        let mut key_raw = [0u8; 16];
        let _ = aws_lc_rs::rand::fill(&mut key_raw);
        let ws_key = base64::engine::general_purpose::STANDARD.encode(key_raw);
        let mut accept_in = ws_key.clone();
        accept_in.push_str("258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
        let expected_accept = base64::engine::general_purpose::STANDARD
            .encode(digest::digest(&SHA1_FOR_LEGACY_USE_ONLY, accept_in.as_bytes()).as_ref());

        let mut stream = connect_transport(host, port, use_tls, tls_config)?;
        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {ws_key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(req.as_bytes())?;
        stream.flush()?;

        let mut raw = Vec::new();
        let mut byte = [0u8; 1];
        while !raw.ends_with(b"\r\n\r\n") {
            let n = stream.read(&mut byte)?;
            if n == 0 {
                return Err(anyhow!("WebSocket handshake EOF"));
            }
            raw.push(byte[0]);
            if raw.len() > 16 * 1024 {
                return Err(anyhow!("WebSocket handshake headers too large"));
            }
        }
        let mut slots = [httparse::EMPTY_HEADER; 32];
        let mut resp = httparse::Response::new(&mut slots);
        resp.parse(&raw)?;
        if resp.code != Some(101) {
            return Err(anyhow!("WebSocket upgrade rejected (HTTP {:?})", resp.code));
        }
        let got_accept = resp
            .headers
            .iter()
            .find(|h| h.name.eq_ignore_ascii_case("sec-websocket-accept"))
            .map(|h| String::from_utf8_lossy(h.value).trim().to_string());
        if got_accept.as_deref() != Some(expected_accept.as_str()) {
            return Err(anyhow!("WebSocket Sec-WebSocket-Accept mismatch"));
        }

        Ok(Self {
            stream,
            mask_counter: 0x9E37_79B9,
        })
    }

    pub fn send_text(&mut self, text: &str) -> Result<()> {
        self.send_frame(0x81, text.as_bytes())
    }

    pub fn send_binary(&mut self, data: &[u8]) -> Result<()> {
        self.send_frame(0x82, data)
    }

    pub fn close(&mut self) -> Result<()> {
        self.send_frame(0x88, &[])
    }

    fn send_frame(&mut self, first_byte: u8, payload: &[u8]) -> Result<()> {
        self.mask_counter = self.mask_counter.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let mask = self.mask_counter.to_be_bytes();
        let mut frame = Vec::with_capacity(payload.len() + 14);
        frame.push(first_byte);
        let len = payload.len();
        if len < 126 {
            frame.push(0x80 | (len as u8));
        } else if len <= u16::MAX as usize {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(len as u64).to_be_bytes());
        }
        frame.extend_from_slice(&mask);
        for (i, &b) in payload.iter().enumerate() {
            frame.push(b ^ mask[i & 3]);
        }
        self.stream.write_all(&frame)?;
        self.stream.flush()?;
        Ok(())
    }

    pub fn read_message(&mut self) -> Result<Win95WsMessage> {
        loop {
            let mut hdr = [0u8; 2];
            self.stream.read_exact(&mut hdr)?;
            let opcode = hdr[0] & 0x0F;
            let masked = (hdr[1] & 0x80) != 0;
            let mut len = (hdr[1] & 0x7F) as u64;
            if len == 126 {
                let mut ext = [0u8; 2];
                self.stream.read_exact(&mut ext)?;
                len = u16::from_be_bytes(ext) as u64;
            } else if len == 127 {
                let mut ext = [0u8; 8];
                self.stream.read_exact(&mut ext)?;
                len = u64::from_be_bytes(ext);
            }
            let mask = if masked {
                let mut m = [0u8; 4];
                self.stream.read_exact(&mut m)?;
                Some(m)
            } else {
                None
            };
            let mut data = vec![0u8; len as usize];
            self.stream.read_exact(&mut data)?;
            if let Some(m) = mask {
                for (i, b) in data.iter_mut().enumerate() {
                    *b ^= m[i & 3];
                }
            }
            match opcode {
                0x1 => return Ok(Win95WsMessage::Text(String::from_utf8(data)?)),
                0x2 => return Ok(Win95WsMessage::Binary(data)),
                0x8 => return Ok(Win95WsMessage::Close),
                0x9 => self.send_frame(0x8A, &data)?, // Pong
                _ => {}
            }
        }
    }
}

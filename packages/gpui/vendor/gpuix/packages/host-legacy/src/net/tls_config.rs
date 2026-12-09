/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Shared `rustls` + `aws-lc-rs` (`TLSv1.3` + `X25519MLKEM768`) client config
//! builders and peer metadata extractors shared by Tokio and Win95 backends.

use std::io::Cursor;
use std::net::IpAddr;
use std::sync::Arc;

use base64::Engine as _;
use rustls::client::Resumption;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{
    ClientConfig, CommonState, DigitallySignedStruct, Error as RustlsError, NamedGroup,
    ProtocolVersion, RootCertStore, SignatureScheme,
};
use serde::{Deserialize, Serialize};

use crate::tls::cert_sha256;

fn default_true() -> bool {
    true
}

/// Connection parameters deserialized from the JS `node:tls` shim.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsConnectOpts {
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub servername: Option<String>,
    #[serde(default)]
    pub ca: Option<String>,
    #[serde(default)]
    pub extra_ca: Option<String>,
    #[serde(default = "default_true")]
    pub reject_unauthorized: bool,
    #[serde(default)]
    pub min_version: Option<String>,
    #[serde(default)]
    pub max_version: Option<String>,
    #[serde(default)]
    pub ecdh_curve: Option<String>,
    #[serde(default = "default_true")]
    pub no_ticket: bool,
    #[serde(default = "default_true")]
    pub no_delay: bool,
}

/// Post-handshake TLS metadata exposed to `packages/ipc/src/tls.ts`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsPeerInfo {
    pub protocol: String,
    pub kx_group: Option<String>,
    pub authorized: bool,
    pub authorization_error: Option<String>,
    pub resumed: bool,
    pub fingerprint256: Option<String>,
    pub raw_base64: Option<String>,
    pub subject_cn: Option<String>,
}

#[derive(Debug)]
struct AcceptAnyServerCert;

impl ServerCertVerifier for AcceptAnyServerCert {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, RustlsError> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        rustls::crypto::aws_lc_rs::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

pub fn select_crypto_provider(ecdh_curve: Option<&str>) -> rustls::crypto::CryptoProvider {
    let mut provider = rustls::crypto::aws_lc_rs::default_provider();
    let Some(spec) = ecdh_curve.map(str::trim).filter(|s| !s.is_empty()) else {
        return provider;
    };
    let parts: Vec<&str> = spec
        .split(':')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return provider;
    }
    let mut selected = Vec::new();
    for part in parts {
        let group = match part {
            "X25519MLKEM768" | "x25519mlkem768" => {
                Some(rustls::crypto::aws_lc_rs::kx_group::X25519MLKEM768)
            }
            "X25519" | "x25519" => Some(rustls::crypto::aws_lc_rs::kx_group::X25519),
            "prime256v1" | "secp256r1" | "P-256" => {
                Some(rustls::crypto::aws_lc_rs::kx_group::SECP256R1)
            }
            "secp384r1" | "P-384" => Some(rustls::crypto::aws_lc_rs::kx_group::SECP384R1),
            _ => None,
        };
        if let Some(g) = group {
            if !selected
                .iter()
                .any(|existing: &&'static dyn rustls::crypto::SupportedKxGroup| {
                    existing.name() == g.name()
                })
            {
                selected.push(g);
            }
        }
    }
    if !selected.is_empty() {
        provider.kx_groups = selected;
    }
    provider
}

pub fn select_protocol_versions(
    min_version: Option<&str>,
    max_version: Option<&str>,
) -> Vec<&'static rustls::SupportedProtocolVersion> {
    let min = min_version.unwrap_or("TLSv1.2");
    let max = max_version.unwrap_or("TLSv1.3");
    let mut versions = Vec::new();
    if max == "TLSv1.3" || min == "TLSv1.3" {
        versions.push(&rustls::version::TLS13);
    }
    if min != "TLSv1.3" && max != "TLSv1.2" {
        versions.push(&rustls::version::TLS12);
    } else if max == "TLSv1.2" {
        versions.clear();
        versions.push(&rustls::version::TLS12);
    }
    if versions.is_empty() {
        versions.push(&rustls::version::TLS13);
    }
    versions
}

pub fn build_tls_client_config(opts: &TlsConnectOpts) -> Result<ClientConfig, String> {
    let provider = Arc::new(select_crypto_provider(opts.ecdh_curve.as_deref()));
    let versions =
        select_protocol_versions(opts.min_version.as_deref(), opts.max_version.as_deref());
    let builder = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&versions)
        .map_err(|e| format!("Invalid TLS protocol configuration: {e}"))?;

    let mut config = if !opts.reject_unauthorized {
        builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AcceptAnyServerCert))
            .with_no_client_auth()
    } else {
        let mut root_store = RootCertStore::empty();
        if let Some(ca_pem) = opts.ca.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let mut reader = Cursor::new(ca_pem.as_bytes());
            let certs = rustls_pemfile::certs(&mut reader)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("Failed to parse CA PEM: {e}"))?;
            let (added, _) = root_store.add_parsable_certificates(certs);
            if added == 0 {
                return Err("Provided CA bundle contained no valid certificates".to_string());
            }
        } else {
            let _ = root_store
                .add_parsable_certificates(webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().cloned());
            if let Some(extra_pem) = opts
                .extra_ca
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let mut reader = Cursor::new(extra_pem.as_bytes());
                if let Ok(certs) = rustls_pemfile::certs(&mut reader).collect::<Result<Vec<_>, _>>()
                {
                    let _ = root_store.add_parsable_certificates(certs);
                }
            }
        }
        builder.with_root_certificates(root_store).with_no_client_auth()
    };

    if opts.no_ticket || opts.min_version.as_deref() == Some("TLSv1.3") {
        config.resumption = Resumption::disabled();
    }
    Ok(config)
}

fn format_fingerprint256(der: &[u8]) -> String {
    let digest = cert_sha256(der);
    let mut out = String::with_capacity(digest.len() * 3);
    for (i, byte) in digest.iter().enumerate() {
        if i > 0 {
            out.push(':');
        }
        use std::fmt::Write as _;
        let _ = write!(out, "{byte:02X}");
    }
    out
}

fn kx_group_name(group: NamedGroup) -> String {
    match group {
        NamedGroup::X25519MLKEM768 => "X25519MLKEM768".to_string(),
        NamedGroup::X25519 => "X25519".to_string(),
        NamedGroup::secp256r1 => "prime256v1".to_string(),
        NamedGroup::secp384r1 => "secp384r1".to_string(),
        other => format!("{other:?}"),
    }
}

pub fn build_peer_info_from_state(conn: &CommonState, authorized: bool) -> TlsPeerInfo {
    let protocol = match conn.protocol_version() {
        Some(ProtocolVersion::TLSv1_3) => "TLSv1.3".to_string(),
        Some(ProtocolVersion::TLSv1_2) => "TLSv1.2".to_string(),
        Some(other) => format!("{other:?}"),
        None => "unknown".to_string(),
    };
    let kx_group = conn
        .negotiated_key_exchange_group()
        .map(|g| kx_group_name(g.name()));
    let peer_der = conn.peer_certificates().and_then(|list| list.first());
    let fingerprint256 = peer_der.map(|c| format_fingerprint256(c.as_ref()));
    let raw_base64 = peer_der.map(|c| base64::engine::general_purpose::STANDARD.encode(c.as_ref()));
    TlsPeerInfo {
        protocol,
        kx_group,
        authorized,
        authorization_error: None,
        resumed: false,
        fingerprint256,
        raw_base64,
        subject_cn: None,
    }
}

pub fn resolve_server_name(opts: &TlsConnectOpts) -> Result<ServerName<'static>, String> {
    let target = opts
        .servername
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(opts.host.as_str());
    let clean = target.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = clean.parse::<IpAddr>() {
        return Ok(ServerName::IpAddress(ip.into()));
    }
    ServerName::try_from(clean.to_string())
        .map_err(|_| format!("Invalid TLS servername `{target}`"))
}

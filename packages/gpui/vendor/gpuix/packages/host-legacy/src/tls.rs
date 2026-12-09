/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Strict TLS 1.3 + `X25519MLKEM768` post-quantum Hub transport and
//! `webpki-root-certs` public HTTPS configuration for legacy Windows.
//!
//! Mirrors `packages/core/src/protocol/security.ts` and `packages/ipc/src/tls.ts`:
//! - Enforces `TLSv1.3` only (`policy = 'hybrid-required'`).
//! - Restricts key exchange exclusively to `X25519MLKEM768` (no classical fallback).
//! - Disables TLS session ticket resumption (`Resumption::disabled()`, equivalent
//!   to `SSL_OP_NO_TICKET`).
//! - Verifies certificates against an explicit Hub CA store (or bundled Mozilla
//!   `webpki-root-certs` for public endpoints) and optional leaf SHA-256 pinning,
//!   never querying Windows XP's obsolete CryptoAPI store.

use std::sync::Arc;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::{Resumption, WebPkiServerVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, Error, RootCertStore, SignatureScheme};
use sha2::{Digest, Sha256};

#[derive(Debug, thiserror::Error)]
pub enum TlsConfigError {
    #[error("no valid CA certificates were loaded into the Hub root store")]
    EmptyCaStore,
    #[error("failed to construct WebPKI verifier: {0}")]
    Verifier(#[from] rustls::client::VerifierBuilderError),
    #[error("failed to construct rustls configuration: {0}")]
    Rustls(#[from] rustls::Error),
}

/// Computes the SHA-256 digest of a DER-encoded X.509 certificate.
pub fn cert_sha256(der: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(der);
    hasher.finalize().into()
}

/// Returns an `aws-lc-rs` crypto provider restricted strictly to the
/// `X25519MLKEM768` post-quantum hybrid key exchange group.
pub fn hybrid_required_crypto_provider() -> CryptoProvider {
    let mut provider = rustls::crypto::aws_lc_rs::default_provider();
    provider.kx_groups = vec![rustls::crypto::aws_lc_rs::kx_group::X25519MLKEM768];
    provider
}

/// Public HTTPS client configuration backed by `webpki-root-certs` (Mozilla CA
/// bundle) and `aws-lc-rs`, bypassing Windows XP's obsolete CryptoAPI store.
pub fn build_public_webpki_client_config() -> ClientConfig {
    http_client_tls::tls_config()
}

#[derive(Debug)]
struct PinnedHubServerCertVerifier {
    inner: Arc<WebPkiServerVerifier>,
    pinned_leaf_sha256: Option<[u8; 32]>,
}

impl ServerCertVerifier for PinnedHubServerCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        self.inner
            .verify_server_cert(end_entity, intermediates, server_name, ocsp_response, now)?;

        if let Some(expected_pin) = self.pinned_leaf_sha256 {
            let actual_pin = cert_sha256(end_entity.as_ref());
            if actual_pin != expected_pin {
                return Err(Error::General(
                    "Hub leaf certificate SHA-256 fingerprint pin mismatch".to_string(),
                ));
            }
        }

        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

/// Builds a strict Haus Hub `ClientConfig` matching `policy = 'hybrid-required'`:
/// - `TLSv1.3` only
/// - `X25519MLKEM768` key exchange only
/// - Session resumption / tickets disabled (`SSL_OP_NO_TICKET`)
/// - Explicit Hub CA trust roots + optional SHA-256 leaf fingerprint pinning
pub fn build_hub_hybrid_client_config(
    ca_certs_der: &[CertificateDer<'static>],
    pinned_leaf_sha256: Option<[u8; 32]>,
) -> Result<ClientConfig, TlsConfigError> {
    let mut root_store = RootCertStore::empty();
    let (added, _) = root_store.add_parsable_certificates(ca_certs_der.iter().cloned());
    if added == 0 {
        return Err(TlsConfigError::EmptyCaStore);
    }

    let provider = Arc::new(hybrid_required_crypto_provider());
    let webpki_verifier =
        WebPkiServerVerifier::builder_with_provider(Arc::new(root_store), provider.clone())
            .build()?;

    let verifier = Arc::new(PinnedHubServerCertVerifier {
        inner: webpki_verifier,
        pinned_leaf_sha256,
    });

    let mut config = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();

    config.resumption = Resumption::disabled();
    Ok(config)
}

#[cfg(all(test, not(feature = "target-win95")))]
mod tests {
    use super::*;
    use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, KeyPair};
    use rustls::pki_types::PrivateKeyDer;
    use rustls::{NamedGroup, ProtocolVersion, ServerConfig};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio_rustls::{TlsAcceptor, TlsConnector};

    struct TestPki {
        ca_der: CertificateDer<'static>,
        leaf_der: CertificateDer<'static>,
        leaf_key: PrivateKeyDer<'static>,
        leaf_sha256: [u8; 32],
    }

    fn generate_test_pki() -> TestPki {
        let mut ca_params = CertificateParams::new(Vec::new()).expect("ca params");
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        ca_params
            .distinguished_name
            .push(DnType::CommonName, "Haus Test Hub CA");
        let ca_key = KeyPair::generate().expect("ca key");
        let ca_cert = ca_params.self_signed(&ca_key).expect("ca self-sign");

        let mut leaf_params =
            CertificateParams::new(vec!["localhost".to_string(), "127.0.0.1".to_string()])
                .expect("leaf params");
        leaf_params
            .distinguished_name
            .push(DnType::CommonName, "Haus Test Hub");
        let leaf_key = KeyPair::generate().expect("leaf key");
        let leaf_cert = leaf_params
            .signed_by(&leaf_key, &ca_cert, &ca_key)
            .expect("leaf sign");

        let ca_der = ca_cert.der().clone();
        let leaf_der = leaf_cert.der().clone();
        let leaf_sha256 = cert_sha256(leaf_der.as_ref());
        let leaf_key_der = PrivateKeyDer::try_from(leaf_key.serialize_der()).expect("key der");

        TestPki {
            ca_der,
            leaf_der,
            leaf_key: leaf_key_der,
            leaf_sha256,
        }
    }

    fn build_server_config(
        pki: &TestPki,
        kx_groups: Vec<&'static dyn rustls::crypto::SupportedKxGroup>,
    ) -> Arc<ServerConfig> {
        let mut provider = rustls::crypto::aws_lc_rs::default_provider();
        provider.kx_groups = kx_groups;
        let cfg = ServerConfig::builder_with_provider(Arc::new(provider))
            .with_protocol_versions(&[&rustls::version::TLS13])
            .expect("tls13 server")
            .with_no_client_auth()
            .with_single_cert(vec![pki.leaf_der.clone()], pki.leaf_key.clone_key())
            .expect("server cert");
        Arc::new(cfg)
    }

    #[tokio::test]
    async fn hub_hybrid_tls13_x25519mlkem768_handshake_and_pin_succeed() {
        let pki = generate_test_pki();
        let server_cfg = build_server_config(
            &pki,
            vec![rustls::crypto::aws_lc_rs::kx_group::X25519MLKEM768],
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local_addr");
        let acceptor = TlsAcceptor::from(server_cfg);

        let server_task = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.expect("accept");
            let mut tls = acceptor.accept(tcp).await.expect("server handshake");
            let mut buf = [0u8; 4];
            tls.read_exact(&mut buf).await.expect("server read");
            assert_eq!(&buf, b"ping");
            tls.write_all(b"pong").await.expect("server write");
            tls.shutdown().await.expect("server shutdown");
        });

        let client_cfg = build_hub_hybrid_client_config(
            std::slice::from_ref(&pki.ca_der),
            Some(pki.leaf_sha256),
        )
        .expect("client cfg");
        let connector = TlsConnector::from(Arc::new(client_cfg));
        let tcp = TcpStream::connect(addr).await.expect("connect");
        let server_name = ServerName::try_from("localhost").expect("server name");
        let mut tls = connector
            .connect(server_name, tcp)
            .await
            .expect("client handshake");

        let (_, conn) = tls.get_ref();
        assert_eq!(conn.protocol_version(), Some(ProtocolVersion::TLSv1_3));
        assert_eq!(
            conn.negotiated_key_exchange_group().map(|g| g.name()),
            Some(NamedGroup::X25519MLKEM768)
        );

        tls.write_all(b"ping").await.expect("client write");
        let mut reply = [0u8; 4];
        tls.read_exact(&mut reply).await.expect("client read");
        assert_eq!(&reply, b"pong");

        server_task.await.expect("server join");
    }

    #[tokio::test]
    async fn hub_hybrid_rejects_classical_only_server() {
        let pki = generate_test_pki();
        let server_cfg = build_server_config(&pki, vec![rustls::crypto::aws_lc_rs::kx_group::X25519]);
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local_addr");
        let acceptor = TlsAcceptor::from(server_cfg);

        let server_task = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.expect("accept");
            let _ = acceptor.accept(tcp).await;
        });

        let client_cfg = build_hub_hybrid_client_config(
            std::slice::from_ref(&pki.ca_der),
            Some(pki.leaf_sha256),
        )
        .expect("client cfg");
        let connector = TlsConnector::from(Arc::new(client_cfg));
        let tcp = TcpStream::connect(addr).await.expect("connect");
        let server_name = ServerName::try_from("localhost").expect("server name");
        let result = connector.connect(server_name, tcp).await;
        assert!(
            result.is_err(),
            "hybrid-required client must reject classical-only X25519 server"
        );

        let _ = server_task.await;
    }

    #[tokio::test]
    async fn hub_hybrid_rejects_wrong_sha256_pin() {
        let pki = generate_test_pki();
        let server_cfg = build_server_config(
            &pki,
            vec![rustls::crypto::aws_lc_rs::kx_group::X25519MLKEM768],
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local_addr");
        let acceptor = TlsAcceptor::from(server_cfg);

        let server_task = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.expect("accept");
            let _ = acceptor.accept(tcp).await;
        });

        let mut wrong_pin = pki.leaf_sha256;
        wrong_pin[0] ^= 0xff;
        let client_cfg =
            build_hub_hybrid_client_config(std::slice::from_ref(&pki.ca_der), Some(wrong_pin))
                .expect("client cfg");
        let connector = TlsConnector::from(Arc::new(client_cfg));
        let tcp = TcpStream::connect(addr).await.expect("connect");
        let server_name = ServerName::try_from("localhost").expect("server name");
        let result = connector.connect(server_name, tcp).await;
        assert!(result.is_err(), "client must reject mismatched leaf pin");

        let _ = server_task.await;
    }

    #[test]
    fn public_webpki_store_loads_without_platform_verifier() {
        let store = http_client_tls::webpki_root_store();
        assert!(
            store.len() > 100,
            "expected Mozilla webpki-root-certs bundle (>100 roots), got {}",
            store.len()
        );
        let _config = build_public_webpki_client_config();
    }
}

#[cfg(feature = "tls-webpki-roots")]
use std::sync::Arc;
use std::sync::OnceLock;

use rustls::ClientConfig;
#[cfg(all(feature = "platform-verifier", not(feature = "tls-webpki-roots")))]
use rustls_platform_verifier::ConfigVerifierExt;

#[cfg(not(any(feature = "platform-verifier", feature = "tls-webpki-roots")))]
compile_error!(
    "http_client_tls requires either the `platform-verifier` or `tls-webpki-roots` feature"
);

static TLS_CONFIG: OnceLock<rustls::ClientConfig> = OnceLock::new();

#[cfg(feature = "tls-webpki-roots")]
pub fn webpki_root_store() -> rustls::RootCertStore {
    let mut root_store = rustls::RootCertStore::empty();
    let (added, _) = root_store.add_parsable_certificates(
        webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().cloned(),
    );
    assert!(added > 0, "bundled webpki-root-certs store must not be empty");
    root_store
}

pub fn tls_config() -> ClientConfig {
    TLS_CONFIG
        .get_or_init(|| {
            // rustls uses the `aws_lc_rs` provider by default.
            // This only errors if the default provider has already
            // been installed. We can ignore this `Result`.
            let provider = rustls::crypto::aws_lc_rs::default_provider();
            let _ = provider.clone().install_default();

            #[cfg(feature = "tls-webpki-roots")]
            {
                ClientConfig::builder_with_provider(Arc::new(provider))
                    .with_safe_default_protocol_versions()
                    .expect("aws_lc_rs supports default TLS protocol versions")
                    .with_root_certificates(webpki_root_store())
                    .with_no_client_auth()
            }

            #[cfg(all(feature = "platform-verifier", not(feature = "tls-webpki-roots")))]
            {
                ClientConfig::with_platform_verifier()
            }
        })
        .clone()
}

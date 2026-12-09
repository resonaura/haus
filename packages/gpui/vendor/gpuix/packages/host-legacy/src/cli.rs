/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};

use crate::app::run_legacy_gpui_app;
use crate::bundle::{load_bundle_from_path, load_embedded_bundle};
use crate::js::{HostConfig, LegacyJsHost};
use crate::tls::{build_public_webpki_client_config, hybrid_required_crypto_provider};
#[cfg(not(feature = "target-win95"))]
use crate::win2k::init_win2k_process_compat;
#[cfg(feature = "target-win95")]
use crate::win95::init_win95_process_compat;

fn run_bootstrap_self_test() -> anyhow::Result<()> {
    // Exercise std::sync::Mutex + Condvar (WaitOnAddress / SRWLock thunks on Win2K/XP).
    let ready = Arc::new((Mutex::new(false), Condvar::new()));
    let ready_worker = ready.clone();
    let handle = std::thread::spawn(move || {
        let (lock, cvar) = &*ready_worker;
        let mut flag = lock.lock().expect("mutex poisoned");
        *flag = true;
        cvar.notify_one();
    });
    {
        let (lock, cvar) = &*ready;
        let mut flag = lock.lock().expect("mutex poisoned");
        while !*flag {
            flag = cvar.wait(flag).expect("condvar wait");
        }
    }
    handle.join().expect("worker join");

    // Verify bundled webpki-root-certs + aws-lc-rs X25519MLKEM768 provider + KEM round-trip.
    let provider = hybrid_required_crypto_provider();
    assert_eq!(provider.kx_groups.len(), 1);
    let kx = provider.kx_groups[0];
    let client_kx = kx
        .start()
        .map_err(|e| anyhow::anyhow!("X25519MLKEM768 start failed: {e}"))?;
    let server_res = kx
        .start_and_complete(client_kx.pub_key())
        .map_err(|e| anyhow::anyhow!("X25519MLKEM768 server complete failed: {e}"))?;
    let client_secret = client_kx
        .complete(&server_res.pub_key)
        .map_err(|e| anyhow::anyhow!("X25519MLKEM768 client complete failed: {e}"))?;
    assert_eq!(
        client_secret.secret_bytes(),
        server_res.secret.secret_bytes(),
        "X25519MLKEM768 shared secrets must match"
    );
    let _public_tls = build_public_webpki_client_config();
    #[cfg(feature = "target-win95")]
    {
        let _http = crate::net::win95::Win95HttpClient::new();
        crate::net::win95::wsock::ensure_wsock11()?;
    }
    #[cfg(not(feature = "target-win95"))]
    {
        let _http = reqwest_client::ReqwestClient::new();

        // Exercise tokio runtime + WinSock2/IOCP initialization.
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
            let _addr = listener.local_addr()?;
            Ok::<(), std::io::Error>(())
        })?;
    }
    Ok(())
}

fn parse_bundle_arg(args: &[String]) -> Option<PathBuf> {
    args.windows(2)
        .find(|w| w[0] == "--bundle")
        .map(|w| PathBuf::from(&w[1]))
}

pub fn run_cli() -> anyhow::Result<()> {
    #[cfg(feature = "target-win95")]
    init_win95_process_compat();
    #[cfg(not(feature = "target-win95"))]
    init_win2k_process_compat();
    let args: Vec<String> = std::env::args().collect();

    if args.iter().any(|arg| arg == "--self-test") {
        run_bootstrap_self_test()?;
        return Ok(());
    }

    if args.iter().any(|arg| arg == "--phase1-shell") {
        run_legacy_gpui_app();
        return Ok(());
    }

    let bundle = if let Some(path) = parse_bundle_arg(&args) {
        Some(load_bundle_from_path(&path)?)
    } else {
        load_embedded_bundle()?
    };

    if let Some(source) = bundle {
        let host = LegacyJsHost::new(HostConfig::default())?;
        host.eval_bundle(&source)?;
        let code = host.run_until_exit()?;
        if !args.iter().any(|arg| arg == "--check-native") && host.latest_renderer().is_none() {
            let diag = host.diagnostics();
            let d = diag.lock().unwrap();
            if !d.uncaught_errors.is_empty() {
                return Err(anyhow::anyhow!(
                    "JavaScript startup error:\n{}",
                    d.uncaught_errors.join("\n")
                ));
            }
        }
        if code != 0 {
            std::process::exit(code);
        }
        return Ok(());
    }

    run_legacy_gpui_app();
    Ok(())
}

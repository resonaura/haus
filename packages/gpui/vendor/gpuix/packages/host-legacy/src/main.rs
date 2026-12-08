/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#![cfg_attr(
    all(target_os = "windows", not(feature = "console")),
    windows_subsystem = "windows"
)]

use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};

use haus_desktop_legacy::app::run_legacy_gpui_app;
use haus_desktop_legacy::bundle::{load_bundle_from_path, load_embedded_bundle};
use haus_desktop_legacy::js::{HostConfig, LegacyJsHost};
use haus_desktop_legacy::tls::{
    build_public_webpki_client_config, hybrid_required_crypto_provider,
};

fn run_bootstrap_self_test() -> anyhow::Result<()> {
    // Exercise std::sync::Mutex + Condvar (WaitOnAddress / SRWLock thunks on XP).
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

    // Verify bundled webpki-root-certs + aws-lc-rs X25519MLKEM768 provider.
    let provider = hybrid_required_crypto_provider();
    assert_eq!(provider.kx_groups.len(), 1);
    let _public_tls = build_public_webpki_client_config();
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
    Ok(())
}

fn parse_bundle_arg(args: &[String]) -> Option<PathBuf> {
    args.windows(2)
        .find(|w| w[0] == "--bundle")
        .map(|w| PathBuf::from(&w[1]))
}

fn main() -> anyhow::Result<()> {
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
        if code != 0 {
            std::process::exit(code);
        }
        return Ok(());
    }

    run_legacy_gpui_app();
    Ok(())
}

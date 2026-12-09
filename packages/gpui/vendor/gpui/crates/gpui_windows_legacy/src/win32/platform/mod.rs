/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

mod credentials;
mod impl_platform;
mod wndproc;

use std::rc::Rc;
use std::sync::Arc;

use anyhow::{Context as _, Result};
use gpui::{
    BackgroundExecutor, ForegroundExecutor, NoopTextSystem, PlatformTextSystem,
    PriorityQueueReceiver,
};
use gpui_cosmic_text::{CosmicTextSystem, LegacyFontOptions};
use parking_lot::RwLock;
use smallvec::SmallVec;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::Graphics::Gdi::{RDW_INVALIDATE, RedrawWindow};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::System::Ole::{OleInitialize, OleUninitialize};
use windows::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyWindow, HICON, IDI_APPLICATION, IMAGE_ICON, LR_DEFAULTSIZE, LR_SHARED, WINDOW_EX_STYLE,
    WS_OVERLAPPED,
};
#[cfg(feature = "target-win95")]
use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExA, LoadImageA};
#[cfg(feature = "target-win95")]
use windows::core::PCSTR;
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, LoadImageW};
#[cfg(not(feature = "target-win95"))]
use windows::core::w;

use crate::dispatcher::LegacyDispatcher;
use crate::renderer::RuntimeGraphicsCapabilities;

use super::dpi::init_process_dpi_awareness;
use super::util::{
    SafeHwnd, WM_GPUI_TASK_DISPATCHED_ON_MAIN_THREAD, get_module_handle, post_message,
};
use super::vsync::{FrameSignal, LegacyVsyncProvider};

#[cfg(feature = "target-win95")]
use self::wndproc::PLATFORM_CLASS_NAME_A;
#[cfg(not(feature = "target-win95"))]
use self::wndproc::PLATFORM_CLASS_NAME;
use self::wndproc::{LegacyPlatformInner, PlatformCreateParams, register_platform_class};

/// Self-contained Windows NT 5.1+ (`XP SP3` – `Win7+`) GPUI [`gpui::Platform`].
pub struct LegacyWindowsPlatform {
    inner: Rc<LegacyPlatformInner>,
    raw_window_handles: Arc<RwLock<SmallVec<[SafeHwnd; 4]>>>,
    headless: bool,
    icon: HICON,
    background_executor: BackgroundExecutor,
    foreground_executor: ForegroundExecutor,
    text_system: Arc<dyn PlatformTextSystem>,
    dispatcher: Arc<LegacyDispatcher>,
    handle: HWND,
    ole_initialized: bool,
    graphics_caps: RuntimeGraphicsCapabilities,
    frame_signal: Arc<FrameSignal>,
}

impl LegacyWindowsPlatform {
    pub fn new(headless: bool) -> Result<Self> {
        init_process_dpi_awareness();
        let graphics_caps = RuntimeGraphicsCapabilities::probe();
        log::info!(
            "Haus LegacyWindowsPlatform initialized (backend={:?}, d3d9={}, d3d9ex={}, opengl={})",
            graphics_caps.select_backend(),
            graphics_caps.has_d3d9_dll,
            graphics_caps.has_d3d9ex,
            graphics_caps.has_opengl32_dll,
        );

        #[cfg(not(feature = "target-win95"))]
        let ole_initialized = unsafe { OleInitialize(None).is_ok() };
        #[cfg(feature = "target-win95")]
        let ole_initialized = false;

        let text_system: Arc<dyn PlatformTextSystem> = if headless {
            Arc::new(NoopTextSystem::new())
        } else {
            Arc::new(CosmicTextSystem::new_legacy_windows(
                &LegacyFontOptions::default(),
            ))
        };

        let (main_sender, main_receiver) = PriorityQueueReceiver::new();
        let validation_number = (std::process::id() as usize)
            .wrapping_mul(0x9E37_79B9)
            ^ 0x517C_C1B7;
        let raw_window_handles = Arc::new(RwLock::new(SmallVec::new()));

        register_platform_class();
        let mut create = PlatformCreateParams {
            raw_window_handles: Arc::downgrade(&raw_window_handles),
            validation_number,
            main_receiver: Some(main_receiver),
            inner: None,
        };

        // Top-level hidden overlapped window (NOT HWND_MESSAGE) so Win95/2000/XP delivers
        // WM_POWERBROADCAST wake notifications without RegisterSuspendResumeNotification.
        #[cfg(feature = "target-win95")]
        let handle = unsafe {
            CreateWindowExA(
                WINDOW_EX_STYLE(0),
                PLATFORM_CLASS_NAME_A,
                PCSTR(c"HausLegacyPlatform".as_ptr().cast()),
                WS_OVERLAPPED,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(get_module_handle().into()),
                Some((&mut create as *mut PlatformCreateParams).cast()),
            )
        }
        .context("Failed to create LegacyWindowsPlatform helper window")?;

        #[cfg(not(feature = "target-win95"))]
        let handle = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                PLATFORM_CLASS_NAME,
                w!("HausLegacyPlatform"),
                WS_OVERLAPPED,
                0,
                0,
                0,
                0,
                None,
                None,
                Some(get_module_handle().into()),
                Some((&mut create as *mut PlatformCreateParams).cast()),
            )
        }
        .context("Failed to create LegacyWindowsPlatform helper window")?;

        let inner = create
            .inner
            .take()
            .context("WM_NCCREATE did not initialize LegacyPlatformInner")?;
        inner.helper_hwnd.set(handle);

        let safe_handle = SafeHwnd(handle);
        let dispatcher = Arc::new(LegacyDispatcher::new(
            main_sender,
            Box::new(move || unsafe {
                let _ = post_message(
                    Some(safe_handle.as_raw()),
                    WM_GPUI_TASK_DISPATCHED_ON_MAIN_THREAD,
                    WPARAM(validation_number),
                    LPARAM(0),
                );
            }),
        ));
        *inner.dispatcher.borrow_mut() = Some(dispatcher.clone());

        let background_executor = BackgroundExecutor::new(dispatcher.clone());
        let foreground_executor = ForegroundExecutor::new(dispatcher.clone());
        let icon = if headless {
            HICON::default()
        } else {
            load_default_icon()
        };

        Ok(Self {
            inner,
            raw_window_handles,
            headless,
            icon,
            background_executor,
            foreground_executor,
            text_system,
            dispatcher,
            handle,
            ole_initialized,
            graphics_caps,
            frame_signal: Arc::new(FrameSignal::new()),
        })
    }

    pub fn graphics_capabilities(&self) -> RuntimeGraphicsCapabilities {
        self.graphics_caps
    }

    pub(super) fn post_to_all_windows(&self, message: u32, wparam: WPARAM, lparam: LPARAM) {
        for hwnd in self.raw_window_handles.read().iter() {
            unsafe {
                let _ = post_message(Some(hwnd.as_raw()), message, wparam, lparam);
            }
        }
    }

    pub(super) fn find_active_hwnd(&self) -> Option<HWND> {
        let active = unsafe { GetActiveWindow() };
        if active.is_invalid() {
            return None;
        }
        self.raw_window_handles
            .read()
            .iter()
            .find(|h| h.as_raw() == active)
            .map(|h| h.as_raw())
    }

    pub(super) fn spawn_vsync_thread(&self) -> Option<std::thread::JoinHandle<()>> {
        let windows = Arc::downgrade(&self.raw_window_handles);
        let signal = self.frame_signal.clone();
        std::thread::Builder::new()
            .name("gpui-legacy-vsync".to_string())
            .spawn(move || {
                let mut vsync = LegacyVsyncProvider::new();
                while signal.wait_for_request() {
                    vsync.wait_for_vsync();
                    if signal.is_stopped() {
                        break;
                    }
                    let Some(all_windows) = windows.upgrade() else {
                        break;
                    };
                    for hwnd in all_windows.read().iter() {
                        unsafe {
                            let _ = RedrawWindow(Some(hwnd.as_raw()), None, None, RDW_INVALIDATE);
                        }
                    }
                }
            })
            .ok()
    }
}

impl Drop for LegacyWindowsPlatform {
    fn drop(&mut self) {
        self.inner.notifier.borrow_mut().cleanup(self.handle);
        self.dispatcher.shutdown();
        unsafe {
            let _ = DestroyWindow(self.handle);
            #[cfg(not(feature = "target-win95"))]
            if self.ole_initialized {
                OleUninitialize();
            }
            #[cfg(feature = "target-win95")]
            let _ = self.ole_initialized;
        }
    }
}

fn load_default_icon() -> HICON {
    #[cfg(feature = "target-win95")]
    let h = unsafe {
        LoadImageA(
            None,
            PCSTR(IDI_APPLICATION.0 as *const u8),
            IMAGE_ICON,
            0,
            0,
            LR_DEFAULTSIZE | LR_SHARED,
        )
    }
    .unwrap_or_default();
    #[cfg(not(feature = "target-win95"))]
    let h = unsafe {
        LoadImageW(
            None,
            IDI_APPLICATION,
            IMAGE_ICON,
            0,
            0,
            LR_DEFAULTSIZE | LR_SHARED,
        )
    }
    .unwrap_or_default();
    HICON(h.0)
}

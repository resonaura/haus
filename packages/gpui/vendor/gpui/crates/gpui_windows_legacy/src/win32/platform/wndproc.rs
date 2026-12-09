/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Once};
use std::time::Duration;

use gpui::{Action, CursorStyle, OwnedMenu, PriorityQueueReceiver, RunnableVariant};
use parking_lot::RwLock;
use smallvec::SmallVec;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    GWLP_USERDATA, HCURSOR, MSG, PM_QS_INPUT, PM_QS_PAINT, PM_REMOVE, PostQuitMessage,
    TranslateMessage, WM_KEYDOWN, WM_NCCREATE, WM_NCDESTROY, WM_POWERBROADCAST, WM_SYSKEYDOWN,
};
#[cfg(feature = "target-win95")]
use windows::Win32::UI::WindowsAndMessaging::{CREATESTRUCTA, RegisterClassA, WNDCLASSA};
#[cfg(feature = "target-win95")]
use windows::core::PCSTR;
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::WindowsAndMessaging::{CREATESTRUCTW, RegisterClassW, WNDCLASSW};
#[cfg(not(feature = "target-win95"))]
use windows::core::{PCWSTR, w};

use crate::dispatcher::LegacyDispatcher;

use super::super::events::DrawCoordinator;
use super::super::notify::LegacyNotifier;
use super::super::util::{
    SafeHwnd, WM_GPUI_CLOSE_ONE_WINDOW, WM_GPUI_END_SESSION, WM_GPUI_KEYBOARD_LAYOUT_CHANGED,
    WM_GPUI_KEYDOWN, WM_GPUI_TASK_DISPATCHED_ON_MAIN_THREAD, WM_GPUI_TRAY_NOTIFY,
    def_window_proc, dispatch_message, get_module_handle, get_window_long, load_cursor,
    peek_message, post_message, send_message, set_window_long,
};

#[cfg(not(feature = "target-win95"))]
pub(super) const PLATFORM_CLASS_NAME: PCWSTR = w!("Haus::LegacyPlatform");
#[cfg(feature = "target-win95")]
pub(super) const PLATFORM_CLASS_NAME_A: PCSTR = PCSTR(c"Haus::LegacyPlatform".as_ptr().cast());
const PBT_APMRESUMESUSPEND: usize = 0x0007;
const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;

#[derive(Default)]
pub(super) struct PlatformCallbacks {
    pub(super) open_urls: Cell<Option<Box<dyn FnMut(Vec<String>)>>>,
    pub(super) quit: Cell<Option<Box<dyn FnMut() -> bool>>>,
    pub(super) reopen: Cell<Option<Box<dyn FnMut()>>>,
    pub(super) app_menu_action: Cell<Option<Box<dyn FnMut(&dyn Action)>>>,
    pub(super) will_open_app_menu: Cell<Option<Box<dyn FnMut()>>>,
    pub(super) validate_app_menu_command: Cell<Option<Box<dyn FnMut(&dyn Action) -> bool>>>,
    pub(super) keyboard_layout_change: Cell<Option<Box<dyn FnMut()>>>,
    pub(super) system_wake: Cell<Option<Box<dyn FnMut()>>>,
}

pub(super) struct LegacyPlatformInner {
    pub(super) callbacks: PlatformCallbacks,
    pub(super) menus: RefCell<Vec<OwnedMenu>>,
    pub(super) current_cursor: Cell<Option<HCURSOR>>,
    pub(super) cursor_visible: Arc<AtomicBool>,
    pub(super) draw_coordinator: Rc<DrawCoordinator>,
    pub(super) notifier: RefCell<LegacyNotifier>,
    pub(super) raw_window_handles: std::sync::Weak<RwLock<SmallVec<[SafeHwnd; 4]>>>,
    pub(super) validation_number: usize,
    pub(super) main_receiver: RefCell<PriorityQueueReceiver<RunnableVariant>>,
    pub(super) dispatcher: RefCell<Option<Arc<LegacyDispatcher>>>,
    pub(super) helper_hwnd: Cell<HWND>,
}

pub(super) struct PlatformCreateParams {
    pub(super) raw_window_handles: std::sync::Weak<RwLock<SmallVec<[SafeHwnd; 4]>>>,
    pub(super) validation_number: usize,
    pub(super) main_receiver: Option<PriorityQueueReceiver<RunnableVariant>>,
    pub(super) inner: Option<Rc<LegacyPlatformInner>>,
}

impl LegacyPlatformInner {
    pub(super) fn with_callback<T>(
        &self,
        project: impl Fn(&PlatformCallbacks) -> &Cell<Option<T>>,
        f: impl FnOnce(&mut T),
    ) {
        if let Some(mut cb) = project(&self.callbacks).take() {
            f(&mut cb);
            project(&self.callbacks).set(Some(cb));
        }
    }

    fn handle_msg(&self, hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        let handled = match msg {
            WM_GPUI_CLOSE_ONE_WINDOW
            | WM_GPUI_TASK_DISPATCHED_ON_MAIN_THREAD
            | WM_GPUI_KEYBOARD_LAYOUT_CHANGED
            | WM_GPUI_END_SESSION
                if wparam.0 == self.validation_number =>
            {
                match msg {
                    WM_GPUI_CLOSE_ONE_WINDOW => {
                        self.remove_window(HWND(lparam.0 as *mut _));
                        Some(0)
                    }
                    WM_GPUI_TASK_DISPATCHED_ON_MAIN_THREAD => self.run_foreground_tasks(),
                    WM_GPUI_KEYBOARD_LAYOUT_CHANGED => {
                        self.with_callback(|c| &c.keyboard_layout_change, |cb| cb());
                        Some(0)
                    }
                    WM_GPUI_END_SESSION => {
                        let mut done = false;
                        self.with_callback(|c| &c.quit, |cb| done = cb());
                        if done {
                            std::process::exit(0);
                        }
                        unsafe { PostQuitMessage(0) };
                        Some(0)
                    }
                    _ => None,
                }
            }
            WM_POWERBROADCAST => {
                if wparam.0 == PBT_APMRESUMEAUTOMATIC || wparam.0 == PBT_APMRESUMESUSPEND {
                    self.with_callback(|c| &c.system_wake, |cb| cb());
                }
                Some(1)
            }
            WM_GPUI_TRAY_NOTIFY => {
                self.notifier.borrow_mut().handle_tray_message(lparam);
                Some(0)
            }
            _ => None,
        };
        if let Some(res) = handled {
            LRESULT(res)
        } else {
            unsafe { def_window_proc(hwnd, msg, wparam, lparam) }
        }
    }

    fn remove_window(&self, target: HWND) {
        if let Some(all) = self.raw_window_handles.upgrade() {
            let mut guard = all.write();
            if let Some(pos) = guard.iter().position(|h| h.as_raw() == target) {
                guard.remove(pos);
            }
        }
    }

    fn run_foreground_tasks(&self) -> Option<isize> {
        let dispatcher = self.dispatcher.borrow().clone()?;
        let mut rx = self.main_receiver.borrow().clone();
        let has_more = dispatcher.drain_main_thread_tasks(&mut rx, Duration::from_millis(10));
        if has_more {
            let mut msg = MSG::default();
            unsafe {
                if peek_message(&mut msg, PM_REMOVE | PM_QS_PAINT).as_bool() {
                    if translate_accelerator(&msg).is_none() {
                        let _ = TranslateMessage(&msg);
                        dispatch_message(&msg);
                    }
                }
                while peek_message(&mut msg, PM_REMOVE | PM_QS_INPUT).as_bool() {
                    if translate_accelerator(&msg).is_none() {
                        let _ = TranslateMessage(&msg);
                        dispatch_message(&msg);
                    }
                }
                if post_message(
                    Some(self.helper_hwnd.get()),
                    WM_GPUI_TASK_DISPATCHED_ON_MAIN_THREAD,
                    WPARAM(self.validation_number),
                    LPARAM(0),
                )
                .is_err()
                {
                    dispatcher.wake_posted.store(false, Ordering::Release);
                }
            }
        }
        Some(0)
    }
}

pub(super) fn translate_accelerator(msg: &MSG) -> Option<()> {
    if msg.message != WM_KEYDOWN && msg.message != WM_SYSKEYDOWN {
        return None;
    }
    let result = unsafe {
        send_message(
            msg.hwnd,
            WM_GPUI_KEYDOWN,
            Some(msg.wParam),
            Some(msg.lParam),
        )
    };
    (result.0 == 0).then_some(())
}

pub(super) fn register_platform_class() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        #[cfg(feature = "target-win95")]
        {
            let wc = WNDCLASSA {
                lpfnWndProc: Some(platform_window_procedure),
                hInstance: get_module_handle().into(),
                lpszClassName: PLATFORM_CLASS_NAME_A,
                ..Default::default()
            };
            unsafe { RegisterClassA(&wc) };
        }
        #[cfg(not(feature = "target-win95"))]
        {
            let wc = WNDCLASSW {
                lpfnWndProc: Some(platform_window_procedure),
                hInstance: get_module_handle().into(),
                lpszClassName: PLATFORM_CLASS_NAME,
                ..Default::default()
            };
            unsafe { RegisterClassW(&wc) };
        }
    });
}

unsafe extern "system" fn platform_window_procedure(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_NCCREATE {
        #[cfg(feature = "target-win95")]
        let create_params_ptr = unsafe { (*(lparam.0 as *const CREATESTRUCTA)).lpCreateParams };
        #[cfg(not(feature = "target-win95"))]
        let create_params_ptr = unsafe { (*(lparam.0 as *const CREATESTRUCTW)).lpCreateParams };
        let params = unsafe { &mut *(create_params_ptr as *mut PlatformCreateParams) };
        let inner = Rc::new(LegacyPlatformInner {
            callbacks: PlatformCallbacks::default(),
            menus: RefCell::new(Vec::new()),
            current_cursor: Cell::new(load_cursor(CursorStyle::Arrow)),
            cursor_visible: Arc::new(AtomicBool::new(true)),
            draw_coordinator: Rc::new(DrawCoordinator::new()),
            notifier: RefCell::new(LegacyNotifier::new()),
            raw_window_handles: params.raw_window_handles.clone(),
            validation_number: params.validation_number,
            main_receiver: RefCell::new(params.main_receiver.take().expect("main receiver")),
            dispatcher: RefCell::new(None),
            helper_hwnd: Cell::new(hwnd),
        });
        let weak = Box::new(Rc::downgrade(&inner));
        unsafe { set_window_long(hwnd, GWLP_USERDATA, Box::into_raw(weak) as isize) };
        params.inner = Some(inner);
        return unsafe { def_window_proc(hwnd, msg, wparam, lparam) };
    }

    let ptr = unsafe { get_window_long(hwnd, GWLP_USERDATA) } as *mut Weak<LegacyPlatformInner>;
    if ptr.is_null() {
        return unsafe { def_window_proc(hwnd, msg, wparam, lparam) };
    }

    let result = if let Some(inner) = unsafe { &*ptr }.upgrade() {
        inner.handle_msg(hwnd, msg, wparam, lparam)
    } else {
        unsafe { def_window_proc(hwnd, msg, wparam, lparam) }
    };

    if msg == WM_NCDESTROY {
        unsafe {
            set_window_long(hwnd, GWLP_USERDATA, 0);
            drop(Box::from_raw(ptr));
        }
    }
    result
}

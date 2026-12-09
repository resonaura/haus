/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::rc::Rc;
use std::sync::atomic::Ordering;

use gpui::{ModifiersChangedEvent, PlatformInput, WindowControlArea};
use gpui_util::ResultExt;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::UI::Input::KeyboardAndMouse::{EnableWindow, IsWindowEnabled};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowRect, HCURSOR, HTBOTTOM, HTBOTTOMLEFT, HTBOTTOMRIGHT, HTCAPTION, HTCLIENT, HTCLOSE,
    HTLEFT, HTMAXBUTTON, HTMINBUTTON, HTRIGHT, HTTOP, HTTOPLEFT, HTTOPRIGHT, NCCALCSIZE_PARAMS,
    SWP_NOACTIVATE, SWP_NOZORDER, SetCursor, SetForegroundWindow, SetWindowPos, WM_NCCALCSIZE,
};
#[cfg(not(feature = "target-win95"))]
use windows::core::PCWSTR;
#[cfg(feature = "target-win95")]
use windows::Win32::UI::WindowsAndMessaging::KillTimer;

use super::super::display::LegacyDisplay;
use super::super::dpi::{
    USER_DEFAULT_SCREEN_DPI, dpi_for_window, frame_thickness_x, frame_thickness_y,
    try_configure_dwm_dark_mode,
};
use super::super::keyboard::{current_capslock, current_modifiers};
use super::super::util::{
    HiLoWord, WM_GPUI_CLOSE_ONE_WINDOW, WM_GPUI_END_SESSION, WM_GPUI_KEYBOARD_LAYOUT_CHANGED,
    def_window_proc, post_message, send_message, system_appearance,
};
use super::super::window::LegacyWindowInner;

impl LegacyWindowInner {
    pub(super) fn handle_calc_client_size(
        &self,
        handle: HWND,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> Option<isize> {
        if !self.hide_title_bar || self.state.is_fullscreen() || wparam.0 == 0 {
            return None;
        }
        unsafe {
            let params = lparam.0 as *mut NCCALCSIZE_PARAMS;
            let saved_top = (*params).rgrc[0].top;
            let result = def_window_proc(handle, WM_NCCALCSIZE, wparam, lparam);
            (*params).rgrc[0].top = saved_top;
            if self.state.is_maximized() {
                (*params).rgrc[0].top += frame_thickness_x(dpi_for_window(handle));
            }
            Some(result.0)
        }
    }

    pub(super) fn handle_dpi_changed_msg(
        &self,
        handle: HWND,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> Option<isize> {
        let new_scale = (wparam.loword() as f32) / (USER_DEFAULT_SCREEN_DPI as f32);
        self.state.scale_factor.set(new_scale);
        self.state.border_offset.update(handle).log_err();

        let rect = if self.state.is_maximized() {
            if let Some((_mon, work)) = LegacyDisplay::monitor_rects_for_window(handle) {
                work
            } else {
                unsafe { *(lparam.0 as *const RECT) }
            }
        } else {
            unsafe { *(lparam.0 as *const RECT) }
        };
        unsafe {
            let _ = SetWindowPos(
                handle,
                None,
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
        Some(0)
    }

    pub(super) fn handle_display_change_msg(&self, handle: HWND) -> Option<isize> {
        if let Some(display) = LegacyDisplay::for_window(handle) {
            self.state.display.set(display);
        }
        Some(0)
    }

    pub(super) fn handle_hit_test_msg(&self, handle: HWND, lparam: LPARAM) -> Option<isize> {
        if !self.hide_title_bar {
            return None;
        }
        let area = self.state.callbacks.hit_test_window_control.take().map(|mut cb| {
            let res = cb();
            self.state.callbacks.hit_test_window_control.set(Some(cb));
            res
        })?;
        let drag_area = match area {
            Some(WindowControlArea::Drag) if self.is_movable => Some(HTCAPTION as isize),
            Some(WindowControlArea::Close) => Some(HTCLOSE as isize),
            Some(WindowControlArea::Max) => Some(HTMAXBUTTON as isize),
            Some(WindowControlArea::Min) => Some(HTMINBUTTON as isize),
            _ => Some(HTCLIENT as isize),
        };
        if self.is_resizable && !self.state.is_maximized() {
            let dpi = dpi_for_window(handle);
            let frame_x = frame_thickness_x(dpi);
            let frame_y = frame_thickness_y(dpi);
            let mut pt = POINT {
                x: lparam.signed_loword() as i32,
                y: lparam.signed_hiword() as i32,
            };
            unsafe {
                let _ = ScreenToClient(handle, &mut pt);
            }
            if pt.y >= 0 && pt.y <= frame_y {
                let mut rect = RECT::default();
                unsafe {
                    let _ = GetWindowRect(handle, &mut rect);
                }
                let right = rect.right - rect.left - 1;
                return Some(if pt.x <= 0 {
                    HTTOPLEFT
                } else if pt.x >= right - 2 * frame_x {
                    HTTOPRIGHT
                } else {
                    HTTOP
                } as isize);
            }
        }
        drag_area
    }

    pub(super) fn handle_activate_msg(self: &Rc<Self>, wparam: WPARAM) -> Option<isize> {
        let activated = wparam.loword() > 0;
        if !activated {
            self.state.cursor_visible.store(true, Ordering::Relaxed);
        } else {
            self.state.last_reported_modifiers.set(None);
            self.state.last_reported_capslock.set(None);
            self.dispatch_input(PlatformInput::ModifiersChanged(ModifiersChangedEvent {
                modifiers: current_modifiers(),
                capslock: current_capslock(),
            }));
        }
        let this = self.clone();
        self.executor
            .spawn(async move {
                if let Some(mut cb) = this.state.callbacks.active_status_change.take() {
                    cb(activated);
                    this.state.callbacks.active_status_change.set(Some(cb));
                }
            })
            .detach();
        None
    }

    pub(super) fn handle_close_msg(&self) -> Option<isize> {
        let mut cb = self.state.callbacks.should_close.take()?;
        let should_close = cb();
        self.state.callbacks.should_close.set(Some(cb));
        if should_close { None } else { Some(0) }
    }

    pub(super) fn handle_destroy_msg(&self, handle: HWND) -> Option<isize> {
        #[cfg(feature = "target-win95")]
        unsafe {
            let _ = KillTimer(Some(handle), super::MOUSE_LEAVE_POLL_TIMER_ID);
        }
        if let Some(parent) = self.parent_hwnd {
            unsafe {
                let _ = EnableWindow(parent, true);
                let _ = SetForegroundWindow(parent);
            }
        }
        if let Some(cb) = self.state.callbacks.close.take() {
            cb();
        }
        unsafe {
            let _ = post_message(
                Some(self.platform_window_handle),
                WM_GPUI_CLOSE_ONE_WINDOW,
                WPARAM(self.validation_number),
                LPARAM(handle.0 as isize),
            );
        }
        Some(0)
    }

    pub(super) fn handle_end_session_msg(&self, wparam: WPARAM) -> Option<isize> {
        if wparam.0 != 0 {
            unsafe {
                send_message(
                    self.platform_window_handle,
                    WM_GPUI_END_SESSION,
                    Some(WPARAM(self.validation_number)),
                    None,
                );
            }
        }
        Some(0)
    }

    pub(super) fn handle_cursor_changed(&self, lparam: LPARAM) -> Option<isize> {
        let cursor = (lparam.0 != 0).then_some(HCURSOR(lparam.0 as *mut _));
        let had = self.state.current_cursor.get().is_some();
        self.state.current_cursor.set(cursor);
        if had != cursor.is_some() {
            unsafe { SetCursor(cursor) };
        }
        Some(0)
    }

    pub(super) fn handle_set_cursor(&self, handle: HWND, lparam: LPARAM) -> Option<isize> {
        if unsafe { !IsWindowEnabled(handle).as_bool() }
            || matches!(
                lparam.loword() as u32,
                HTLEFT
                    | HTRIGHT
                    | HTTOP
                    | HTTOPLEFT
                    | HTTOPRIGHT
                    | HTBOTTOM
                    | HTBOTTOMLEFT
                    | HTBOTTOMRIGHT
            )
        {
            return None;
        }
        let cursor = self
            .state
            .cursor_visible
            .load(Ordering::Relaxed)
            .then(|| self.state.current_cursor.get())
            .flatten();
        unsafe { SetCursor(cursor) };
        Some(0)
    }

    pub(super) fn handle_system_settings_changed(
        &self,
        handle: HWND,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> Option<isize> {
        if wparam.0 != 0 {
            self.state.click_state.system_update(wparam.0);
            self.state.border_offset.update(handle).log_err();
        } else {
            #[cfg(feature = "target-win95")]
            let is_immersive = {
                let ptr = lparam.0 as *const std::ffi::c_char;
                !ptr.is_null()
                    && unsafe { std::ffi::CStr::from_ptr(ptr) }.to_str().ok()
                        == Some("ImmersiveColorSet")
            };
            #[cfg(not(feature = "target-win95"))]
            let is_immersive = {
                let param = PCWSTR::from_raw(lparam.0 as *const u16);
                !param.is_null()
                    && unsafe { param.to_string() }.ok().as_deref() == Some("ImmersiveColorSet")
            };
            if is_immersive {
                let next = system_appearance();
                if next != self.state.appearance.get() {
                    self.state.appearance.set(next);
                    try_configure_dwm_dark_mode(handle, next);
                    if let Some(mut cb) = self.state.callbacks.appearance_changed.take() {
                        cb();
                        self.state.callbacks.appearance_changed.set(Some(cb));
                    }
                }
            }
        }
        Some(0)
    }

    pub(super) fn handle_input_language_changed(&self) -> Option<isize> {
        unsafe {
            let _ = post_message(
                Some(self.platform_window_handle),
                WM_GPUI_KEYBOARD_LAYOUT_CHANGED,
                WPARAM(self.validation_number),
                LPARAM(0),
            );
        }
        Some(0)
    }
}

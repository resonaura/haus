/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

mod chrome;
mod ime;
mod mouse;

use std::cell::Cell;
use std::rc::Rc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use gpui::{
    DevicePixels, MouseButton, PlatformInput, PlatformInputHandler, Point, RequestFrameOptions,
    size,
};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
#[cfg(feature = "target-win95")]
use windows::Win32::Foundation::POINT;
use windows::Win32::Graphics::Gdi::{BeginPaint, EndPaint, PAINTSTRUCT};
#[cfg(feature = "target-win95")]
use windows::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetDoubleClickTime, TRACKMOUSEEVENT, TRACKMOUSEEVENT_FLAGS,
};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::Input::KeyboardAndMouse::TrackMouseEvent;
#[cfg(feature = "target-win95")]
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, WindowFromPoint};
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, KillTimer, MA_ACTIVATE, MINMAXINFO, SIZE_MINIMIZED, SM_CXDOUBLECLK,
    SM_CYDOUBLECLK, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOMOVE,
    SWP_NOOWNERZORDER, SWP_NOREPOSITION, SWP_NOSENDCHANGING, SWP_NOSIZE, SWP_NOZORDER, SetCursor,
    SetTimer, SetWindowPos, USER_TIMER_MINIMUM, WM_ACTIVATE, WM_CHAR, WM_CLOSE, WM_CREATE,
    WM_DEADCHAR, WM_DESTROY, WM_DISPLAYCHANGE, WM_DPICHANGED, WM_DROPFILES, WM_ENDSESSION,
    WM_ENTERMENULOOP, WM_ENTERSIZEMOVE, WM_ERASEBKGND, WM_EXITMENULOOP, WM_EXITSIZEMOVE,
    WM_GETMINMAXINFO, WM_IME_COMPOSITION, WM_IME_STARTCOMPOSITION, WM_INPUTLANGCHANGE, WM_KEYUP,
    WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP, WM_MOUSEACTIVATE, WM_MOUSEHWHEEL,
    WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_MOVE, WM_NCCALCSIZE, WM_NCHITTEST, WM_NCLBUTTONDBLCLK,
    WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMBUTTONDOWN, WM_NCMBUTTONUP, WM_NCMOUSELEAVE,
    WM_NCMOUSEMOVE, WM_NCRBUTTONDOWN, WM_NCRBUTTONUP, WM_PAINT, WM_QUERYENDSESSION, WM_RBUTTONDOWN,
    WM_RBUTTONUP, WM_SETCURSOR, WM_SETTINGCHANGE, WM_SHOWWINDOW, WM_SIZE, WM_SYSKEYUP, WM_TIMER,
    WM_XBUTTONDOWN, WM_XBUTTONUP,
};
#[cfg(feature = "target-win95")]
use windows::core::{BOOL, PCSTR};

use crate::dispatcher::LegacyDispatcher;
use crate::renderer::LegacyRenderer;

use super::display::LegacyDisplay;
use super::util::{
    HiLoWord, WM_GPUI_CURSOR_STYLE_CHANGED, WM_GPUI_FORCE_UPDATE_WINDOW, WM_GPUI_KEYDOWN,
    def_window_proc, logical_point,
};
use super::window::LegacyWindowInner;

const SIZE_MOVE_LOOP_TIMER_ID: usize = 1;
#[cfg(feature = "target-win95")]
pub(super) const MOUSE_LEAVE_POLL_TIMER_ID: usize = 2;
const WM_MOUSELEAVE: u32 = 0x02A3;
const HOVER_DEFAULT: u32 = 0xFFFF_FFFF;

pub(crate) struct DrawCoordinator {
    drawing: Cell<bool>,
}

impl DrawCoordinator {
    pub(crate) fn new() -> Self {
        Self {
            drawing: Cell::new(false),
        }
    }

    pub(crate) fn try_begin_draw(&self) -> Option<DrawGuard<'_>> {
        if self.drawing.get() {
            None
        } else {
            self.drawing.set(true);
            Some(DrawGuard { coordinator: self })
        }
    }
}

pub(crate) struct DrawGuard<'a> {
    coordinator: &'a DrawCoordinator,
}

impl Drop for DrawGuard<'_> {
    fn drop(&mut self) {
        self.coordinator.drawing.set(false);
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ClickState {
    button: Cell<MouseButton>,
    last_click: Cell<Instant>,
    last_position: Cell<Point<DevicePixels>>,
    double_click_width: Cell<i32>,
    double_click_height: Cell<i32>,
    double_click_interval: Cell<Duration>,
    pub(crate) current_count: Cell<usize>,
}

impl ClickState {
    pub(crate) fn new() -> Self {
        Self {
            button: Cell::new(MouseButton::Left),
            last_click: Cell::new(Instant::now()),
            last_position: Cell::new(Point::default()),
            double_click_width: Cell::new(unsafe { GetSystemMetrics(SM_CXDOUBLECLK) }),
            double_click_height: Cell::new(unsafe { GetSystemMetrics(SM_CYDOUBLECLK) }),
            double_click_interval: Cell::new(Duration::from_millis(
                unsafe { GetDoubleClickTime() } as u64,
            )),
            current_count: Cell::new(0),
        }
    }

    pub(crate) fn update(&self, button: MouseButton, new_position: Point<DevicePixels>) -> usize {
        let diff = self.last_position.get() - new_position;
        let is_double = self.button.get() == button
            && self.last_click.get().elapsed() < self.double_click_interval.get()
            && diff.x.0.abs() <= self.double_click_width.get()
            && diff.y.0.abs() <= self.double_click_height.get();
        if is_double {
            self.current_count.update(|c| c + 1);
        } else {
            self.current_count.set(1);
        }
        self.last_click.set(Instant::now());
        self.last_position.set(new_position);
        self.button.set(button);
        self.current_count.get()
    }

    pub(crate) fn system_update(&self, wparam: usize) {
        match wparam {
            29 => self
                .double_click_width
                .set(unsafe { GetSystemMetrics(SM_CXDOUBLECLK) }),
            30 => self
                .double_click_height
                .set(unsafe { GetSystemMetrics(SM_CYDOUBLECLK) }),
            32 => self
                .double_click_interval
                .set(Duration::from_millis(unsafe { GetDoubleClickTime() } as u64)),
            _ => {}
        }
    }
}

impl LegacyWindowInner {
    pub(crate) fn handle_msg(
        self: &Rc<Self>,
        handle: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let handled = match msg {
            WM_MOUSEACTIVATE => Some(MA_ACTIVATE as isize),
            WM_ERASEBKGND => Some(1),
            WM_ACTIVATE => self.handle_activate_msg(wparam),
            WM_CREATE => self.handle_create_msg(handle),
            WM_MOVE => self.handle_move_msg(handle, lparam),
            WM_SIZE => self.handle_size_msg(wparam, lparam),
            WM_GETMINMAXINFO => self.handle_get_min_max_info_msg(lparam),
            WM_ENTERSIZEMOVE | WM_ENTERMENULOOP => self.handle_size_move_loop(handle),
            WM_EXITSIZEMOVE | WM_EXITMENULOOP => self.handle_size_move_loop_exit(handle),
            WM_TIMER => self.handle_timer_msg(handle, wparam),
            WM_NCCALCSIZE => self.handle_calc_client_size(handle, wparam, lparam),
            WM_DPICHANGED => self.handle_dpi_changed_msg(handle, wparam, lparam),
            WM_DISPLAYCHANGE => self.handle_display_change_msg(handle),
            WM_NCHITTEST => self.handle_hit_test_msg(handle, lparam),
            WM_PAINT => self.handle_paint_msg(handle),
            WM_CLOSE => self.handle_close_msg(),
            WM_DESTROY => self.handle_destroy_msg(handle),
            WM_QUERYENDSESSION => Some(1),
            WM_ENDSESSION => self.handle_end_session_msg(wparam),
            WM_MOUSEMOVE => self.handle_mouse_move_msg(handle, lparam, wparam),
            WM_MOUSELEAVE | WM_NCMOUSELEAVE => self.handle_mouse_leave_msg(handle),
            WM_NCMOUSEMOVE => self.handle_nc_mouse_move_msg(handle, lparam),
            WM_NCLBUTTONDBLCLK | WM_NCLBUTTONDOWN => {
                self.handle_nc_mouse_down_msg(handle, MouseButton::Left, wparam, lparam)
            }
            WM_NCRBUTTONDOWN => {
                self.handle_nc_mouse_down_msg(handle, MouseButton::Right, wparam, lparam)
            }
            WM_NCMBUTTONDOWN => {
                self.handle_nc_mouse_down_msg(handle, MouseButton::Middle, wparam, lparam)
            }
            WM_NCLBUTTONUP => {
                self.handle_nc_mouse_up_msg(handle, MouseButton::Left, wparam, lparam)
            }
            WM_NCRBUTTONUP => {
                self.handle_nc_mouse_up_msg(handle, MouseButton::Right, wparam, lparam)
            }
            WM_NCMBUTTONUP => {
                self.handle_nc_mouse_up_msg(handle, MouseButton::Middle, wparam, lparam)
            }
            WM_LBUTTONDOWN => self.handle_mouse_down_msg(handle, MouseButton::Left, lparam),
            WM_RBUTTONDOWN => self.handle_mouse_down_msg(handle, MouseButton::Right, lparam),
            WM_MBUTTONDOWN => self.handle_mouse_down_msg(handle, MouseButton::Middle, lparam),
            WM_XBUTTONDOWN => {
                self.handle_xbutton_msg(handle, wparam, lparam, Self::handle_mouse_down_msg)
            }
            WM_LBUTTONUP => self.handle_mouse_up_msg(handle, MouseButton::Left, lparam),
            WM_RBUTTONUP => self.handle_mouse_up_msg(handle, MouseButton::Right, lparam),
            WM_MBUTTONUP => self.handle_mouse_up_msg(handle, MouseButton::Middle, lparam),
            WM_XBUTTONUP => {
                self.handle_xbutton_msg(handle, wparam, lparam, Self::handle_mouse_up_msg)
            }
            WM_MOUSEWHEEL => self.handle_mouse_wheel_msg(handle, wparam, lparam, false),
            WM_MOUSEHWHEEL => self.handle_mouse_wheel_msg(handle, wparam, lparam, true),
            WM_SYSKEYUP => self.handle_syskeyup_msg(wparam, lparam),
            WM_KEYUP => self.handle_keyup_msg(wparam, lparam),
            WM_GPUI_KEYDOWN => self.handle_keydown_msg(wparam, lparam),
            WM_DEADCHAR => {
                self.state.dead_key_pending.set(true);
                Some(0)
            }
            WM_CHAR => self.handle_char_msg(wparam),
            WM_IME_STARTCOMPOSITION => self.handle_ime_position(handle),
            WM_IME_COMPOSITION => self.handle_ime_composition(handle, lparam),
            WM_DROPFILES => self.handle_drop_files_msg(handle, wparam),
            WM_SETCURSOR => self.handle_set_cursor(handle, lparam),
            WM_SETTINGCHANGE => self.handle_system_settings_changed(handle, wparam, lparam),
            WM_INPUTLANGCHANGE => self.handle_input_language_changed(),
            WM_SHOWWINDOW => {
                if wparam.0 == 1 {
                    self.state.frame_signal.request();
                }
                None
            }
            WM_GPUI_CURSOR_STYLE_CHANGED => self.handle_cursor_changed(lparam),
            WM_GPUI_FORCE_UPDATE_WINDOW => self.draw_window(handle, true),
            _ => {
                #[cfg(feature = "target-win95")]
                if self.msh_mousewheel_msg != 0 && msg == self.msh_mousewheel_msg {
                    self.handle_msh_mouse_wheel_msg(handle, wparam, lparam)
                } else {
                    None
                }
                #[cfg(not(feature = "target-win95"))]
                {
                    None
                }
            }
        };
        if let Some(n) = handled {
            LRESULT(n)
        } else {
            unsafe { def_window_proc(handle, msg, wparam, lparam) }
        }
    }

    fn handle_create_msg(&self, handle: HWND) -> Option<isize> {
        if self.hide_title_bar {
            notify_frame_changed(handle);
            Some(0)
        } else {
            None
        }
    }

    fn handle_paint_msg(&self, handle: HWND) -> Option<isize> {
        let mut ps = PAINTSTRUCT::default();
        let paint_hdc = unsafe { BeginPaint(handle, &mut ps) };
        self.state.paint_hdc.set(Some(paint_hdc));
        self.state.drew_this_paint.set(false);
        let res = self.draw_window(handle, false);
        if !self.state.drew_this_paint.get() {
            // Uncovered region on non-composited XP desktop: blit the cached framebuffer cleanly.
            self.state
                .renderer
                .borrow_mut()
                .present_cached(Some(paint_hdc));
        }
        self.state.paint_hdc.set(None);
        unsafe {
            let _ = EndPaint(handle, &ps);
        }
        res.or(Some(0))
    }

    pub(crate) fn draw_window(&self, handle: HWND, force_render: bool) -> Option<isize> {
        let Some(_guard) = self.state.draw_coordinator.try_begin_draw() else {
            if force_render {
                self.state.force_render_pending.set(true);
            }
            return Some(0);
        };
        let force = force_render || self.state.force_render_pending.replace(false);
        let Some(mut callback) = self.state.callbacks.request_frame.take() else {
            return Some(0);
        };
        callback(RequestFrameOptions {
            require_presentation: false,
            force_render: force,
        });
        self.state.callbacks.request_frame.set(Some(callback));
        self.update_ime_enabled(handle);
        Some(0)
    }

    fn handle_move_msg(&self, handle: HWND, lparam: LPARAM) -> Option<isize> {
        let origin = logical_point(
            lparam.signed_loword() as f32,
            lparam.signed_hiword() as f32,
            self.state.scale_factor.get(),
        );
        self.state.origin.set(origin);
        if let Some(display) = LegacyDisplay::for_window(handle) {
            if self.state.display.get().handle != display.handle {
                self.state.display.set(display);
            }
        }
        if let Some(mut cb) = self.state.callbacks.moved.take() {
            cb();
            self.state.callbacks.moved.set(Some(cb));
        }
        Some(0)
    }

    fn handle_size_msg(&self, wparam: WPARAM, lparam: LPARAM) -> Option<isize> {
        if wparam.0 == SIZE_MINIMIZED as usize {
            self.state
                .restore_from_minimized
                .set(self.state.callbacks.request_frame.take());
            return Some(0);
        }
        let device_size = size(
            DevicePixels((lparam.loword() as i32).max(1)),
            DevicePixels((lparam.hiword() as i32).max(1)),
        );
        let scale = self.state.scale_factor.get();
        if let Some(restored) = self.state.restore_from_minimized.take() {
            self.state.callbacks.request_frame.set(Some(restored));
        }
        let logical_size = device_size.to_pixels(scale);
        self.state.logical_size.set(logical_size);
        self.state.renderer.borrow_mut().resize(device_size);
        if let Some(mut cb) = self.state.callbacks.resize.take() {
            cb(logical_size, scale);
            self.state.callbacks.resize.set(Some(cb));
        }
        self.state.frame_signal.request();
        Some(0)
    }

    fn handle_get_min_max_info_msg(&self, lparam: LPARAM) -> Option<isize> {
        let min_size = self.state.min_size?;
        let scale = self.state.scale_factor.get();
        unsafe {
            let info = &mut *(lparam.0 as *mut MINMAXINFO);
            info.ptMinTrackSize.x = (min_size.width.as_f32() * scale) as i32
                + self.state.border_offset.width_offset.get();
            info.ptMinTrackSize.y = (min_size.height.as_f32() * scale) as i32
                + self.state.border_offset.height_offset.get();
        }
        Some(0)
    }

    fn handle_size_move_loop(&self, handle: HWND) -> Option<isize> {
        unsafe {
            let _ = SetTimer(Some(handle), SIZE_MOVE_LOOP_TIMER_ID, USER_TIMER_MINIMUM, None);
        }
        None
    }

    fn handle_size_move_loop_exit(&self, handle: HWND) -> Option<isize> {
        unsafe {
            let _ = KillTimer(Some(handle), SIZE_MOVE_LOOP_TIMER_ID);
        }
        None
    }

    fn handle_timer_msg(&self, handle: HWND, wparam: WPARAM) -> Option<isize> {
        if wparam.0 == SIZE_MOVE_LOOP_TIMER_ID {
            let mut rx = self.main_receiver.clone();
            while let Ok(Some(runnable)) = rx.try_pop() {
                LegacyDispatcher::execute_runnable(runnable);
            }
            self.draw_window(handle, false)
        } else {
            #[cfg(feature = "target-win95")]
            if wparam.0 == MOUSE_LEAVE_POLL_TIMER_ID {
                let mut pt = POINT::default();
                let still_inside = unsafe { GetCursorPos(&mut pt) }.is_ok()
                    && unsafe { WindowFromPoint(pt) } == handle;
                if !still_inside {
                    return self.handle_mouse_leave_msg(handle);
                }
                return Some(0);
            }
            None
        }
    }

    pub(super) fn dispatch_input(&self, input: PlatformInput) -> Option<isize> {
        let Some(mut func) = self.state.callbacks.input.take() else {
            return Some(1);
        };
        let handled = !func(input).propagate;
        self.state.callbacks.input.set(Some(func));
        if handled { Some(0) } else { Some(1) }
    }

    pub(super) fn restore_cursor_after_hide(&self) {
        if !self.state.cursor_visible.swap(true, Ordering::Relaxed) {
            unsafe { SetCursor(self.state.current_cursor.get()) };
        }
    }

    pub(super) fn start_tracking_mouse(&self, handle: HWND, flags: TRACKMOUSEEVENT_FLAGS) {
        if !self.state.hovered.get() {
            self.state.hovered.set(true);
            #[cfg(feature = "target-win95")]
            {
                type TrackMouseEventFn = unsafe extern "system" fn(*mut TRACKMOUSEEVENT) -> BOOL;
                static PROBE: std::sync::OnceLock<Option<TrackMouseEventFn>> =
                    std::sync::OnceLock::new();
                if let Some(tme_fn) = *PROBE.get_or_init(|| unsafe {
                    let user32 = GetModuleHandleA(PCSTR(c"user32.dll".as_ptr().cast())).ok()?;
                    let proc =
                        GetProcAddress(user32, PCSTR(c"TrackMouseEvent".as_ptr().cast()))?;
                    Some(std::mem::transmute(proc))
                }) {
                    let mut tme = TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: flags,
                        hwndTrack: handle,
                        dwHoverTime: HOVER_DEFAULT,
                    };
                    unsafe {
                        let _ = tme_fn(&mut tme);
                    }
                } else {
                    // Stock Win95 RTM lacks TrackMouseEvent: poll cursor leave via lightweight timer.
                    unsafe {
                        let _ = SetTimer(Some(handle), MOUSE_LEAVE_POLL_TIMER_ID, 50, None);
                    }
                }
            }
            #[cfg(not(feature = "target-win95"))]
            unsafe {
                let _ = TrackMouseEvent(&mut TRACKMOUSEEVENT {
                    cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: flags,
                    hwndTrack: handle,
                    dwHoverTime: HOVER_DEFAULT,
                });
            }
            if let Some(mut cb) = self.state.callbacks.hovered_status_change.take() {
                cb(true);
                self.state.callbacks.hovered_status_change.set(Some(cb));
            }
        }
    }

    pub(super) fn with_input_handler<R>(
        &self,
        f: impl FnOnce(&mut PlatformInputHandler) -> R,
    ) -> Option<R> {
        let mut handler = self.state.input_handler.take()?;
        let res = f(&mut handler);
        self.state.input_handler.set(Some(handler));
        Some(res)
    }
}

pub(crate) fn notify_frame_changed(handle: HWND) {
    unsafe {
        let _ = SetWindowPos(
            handle,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED
                | SWP_NOACTIVATE
                | SWP_NOCOPYBITS
                | SWP_NOMOVE
                | SWP_NOOWNERZORDER
                | SWP_NOREPOSITION
                | SWP_NOSENDCHANGING
                | SWP_NOSIZE
                | SWP_NOZORDER,
        );
    }
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::path::PathBuf;
use std::sync::atomic::Ordering;

use gpui::{
    DevicePixels, ExternalPaths, FileDropEvent, MouseButton, MouseDownEvent, MouseMoveEvent,
    MouseUpEvent, NavigationDirection, PlatformInput, Point, ScrollDelta, ScrollWheelEvent,
    TouchPhase, point,
};
use smallvec::SmallVec;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::System::SystemServices::{
    MK_LBUTTON, MK_MBUTTON, MK_RBUTTON, MK_XBUTTON1, MK_XBUTTON2, MODIFIERKEYS_FLAGS,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    ReleaseCapture, SetCapture, TME_LEAVE, TME_NONCLIENT,
};
use windows::Win32::UI::Shell::{DragFinish, DragQueryPoint, HDROP};
#[cfg(feature = "target-win95")]
use windows::Win32::UI::WindowsAndMessaging::KillTimer;
use windows::Win32::UI::WindowsAndMessaging::{
    HTCLOSE, HTMAXBUTTON, HTMINBUTTON, SW_MAXIMIZE, SW_MINIMIZE, SW_NORMAL, ShowWindowAsync,
    WHEEL_DELTA, WM_CLOSE, XBUTTON1, XBUTTON2,
};

use super::super::clipboard::with_file_names;
use super::super::keyboard::current_modifiers;
use super::super::util::{HiLoWord, logical_point, post_message};
use super::super::window::LegacyWindowInner;

impl LegacyWindowInner {
    pub(super) fn handle_mouse_move_msg(
        &self,
        handle: HWND,
        lparam: LPARAM,
        wparam: WPARAM,
    ) -> Option<isize> {
        self.start_tracking_mouse(handle, TME_LEAVE);
        self.restore_cursor_after_hide();
        let flags = MODIFIERKEYS_FLAGS(wparam.loword() as u32);
        let pressed_button = if flags.contains(MK_LBUTTON) {
            Some(MouseButton::Left)
        } else if flags.contains(MK_RBUTTON) {
            Some(MouseButton::Right)
        } else if flags.contains(MK_MBUTTON) {
            Some(MouseButton::Middle)
        } else if flags.contains(MK_XBUTTON1) {
            Some(MouseButton::Navigate(NavigationDirection::Back))
        } else if flags.contains(MK_XBUTTON2) {
            Some(MouseButton::Navigate(NavigationDirection::Forward))
        } else {
            None
        };
        let pos = logical_point(
            lparam.signed_loword() as f32,
            lparam.signed_hiword() as f32,
            self.state.scale_factor.get(),
        );
        self.dispatch_input(PlatformInput::MouseMove(MouseMoveEvent {
            position: pos,
            pressed_button,
            modifiers: current_modifiers(),
        }))
    }

    pub(super) fn handle_mouse_leave_msg(&self, handle: HWND) -> Option<isize> {
        #[cfg(feature = "target-win95")]
        unsafe {
            let _ = KillTimer(Some(handle), super::MOUSE_LEAVE_POLL_TIMER_ID);
        }
        let _ = handle;
        self.state.hovered.set(false);
        self.state.cursor_visible.store(true, Ordering::Relaxed);
        if let Some(mut cb) = self.state.callbacks.hovered_status_change.take() {
            cb(false);
            self.state.callbacks.hovered_status_change.set(Some(cb));
        }
        Some(0)
    }

    pub(super) fn handle_mouse_down_msg(
        &self,
        handle: HWND,
        button: MouseButton,
        lparam: LPARAM,
    ) -> Option<isize> {
        unsafe { SetCapture(handle) };
        let x = lparam.signed_loword();
        let y = lparam.signed_hiword();
        let click_count = self
            .state
            .click_state
            .update(button, point(DevicePixels(x as i32), DevicePixels(y as i32)));
        self.dispatch_input(PlatformInput::MouseDown(MouseDownEvent {
            button,
            position: logical_point(x as f32, y as f32, self.state.scale_factor.get()),
            modifiers: current_modifiers(),
            click_count,
            first_mouse: false,
        }))
    }

    pub(super) fn handle_mouse_up_msg(
        &self,
        _handle: HWND,
        button: MouseButton,
        lparam: LPARAM,
    ) -> Option<isize> {
        unsafe {
            let _ = ReleaseCapture();
        }
        self.dispatch_input(PlatformInput::MouseUp(MouseUpEvent {
            button,
            position: logical_point(
                lparam.signed_loword() as f32,
                lparam.signed_hiword() as f32,
                self.state.scale_factor.get(),
            ),
            modifiers: current_modifiers(),
            click_count: self.state.click_state.current_count.get(),
        }))
    }

    pub(super) fn handle_xbutton_msg(
        &self,
        handle: HWND,
        wparam: WPARAM,
        lparam: LPARAM,
        handler: impl Fn(&Self, HWND, MouseButton, LPARAM) -> Option<isize>,
    ) -> Option<isize> {
        let dir = match wparam.hiword() {
            XBUTTON1 => NavigationDirection::Back,
            XBUTTON2 => NavigationDirection::Forward,
            _ => return Some(1),
        };
        handler(self, handle, MouseButton::Navigate(dir), lparam)
    }

    pub(super) fn handle_mouse_wheel_msg(
        &self,
        handle: HWND,
        wparam: WPARAM,
        lparam: LPARAM,
        horizontal: bool,
    ) -> Option<isize> {
        let modifiers = current_modifiers();
        let is_horiz = horizontal || modifiers.shift;
        let ticks = (wparam.signed_hiword() as f32) / (WHEEL_DELTA as f32);
        let amount = if is_horiz {
            let sign = if horizontal { -1.0 } else { 1.0 };
            sign * ticks * (self.wheel_scroll_chars.get() as f32)
        } else {
            ticks * (self.wheel_scroll_lines.get() as f32)
        };
        let mut pt = POINT {
            x: lparam.signed_loword() as i32,
            y: lparam.signed_hiword() as i32,
        };
        unsafe {
            let _ = ScreenToClient(handle, &mut pt);
        }
        let delta = if is_horiz {
            Point { x: amount, y: 0.0 }
        } else {
            Point { x: 0.0, y: amount }
        };
        self.dispatch_input(PlatformInput::ScrollWheel(ScrollWheelEvent {
            position: logical_point(pt.x as f32, pt.y as f32, self.state.scale_factor.get()),
            delta: ScrollDelta::Lines(delta),
            modifiers,
            touch_phase: TouchPhase::Moved,
        }))
    }

    /// Handles Windows 95 IntelliMouse `MSH_MOUSEWHEEL` (`wparam` holds signed wheel delta directly).
    #[cfg(feature = "target-win95")]
    pub(super) fn handle_msh_mouse_wheel_msg(
        &self,
        handle: HWND,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> Option<isize> {
        let delta_raw = (wparam.0 as i32).clamp(i16::MIN as i32, i16::MAX as i32) as u16;
        let synth_wparam = WPARAM((delta_raw as usize) << 16);
        self.handle_mouse_wheel_msg(handle, synth_wparam, lparam, false)
    }

    pub(super) fn handle_nc_mouse_move_msg(&self, handle: HWND, lparam: LPARAM) -> Option<isize> {
        self.start_tracking_mouse(handle, TME_LEAVE | TME_NONCLIENT);
        self.restore_cursor_after_hide();
        let mut pt = POINT {
            x: lparam.signed_loword() as i32,
            y: lparam.signed_hiword() as i32,
        };
        unsafe {
            let _ = ScreenToClient(handle, &mut pt);
        }
        let handled = self.dispatch_input(PlatformInput::MouseMove(MouseMoveEvent {
            position: logical_point(pt.x as f32, pt.y as f32, self.state.scale_factor.get()),
            pressed_button: None,
            modifiers: current_modifiers(),
        }));
        (handled == Some(0)).then_some(0)
    }

    pub(super) fn handle_nc_mouse_down_msg(
        &self,
        handle: HWND,
        button: MouseButton,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> Option<isize> {
        let mut pt = POINT {
            x: lparam.signed_loword() as i32,
            y: lparam.signed_hiword() as i32,
        };
        unsafe {
            let _ = ScreenToClient(handle, &mut pt);
        }
        let click_count = self
            .state
            .click_state
            .update(button, point(DevicePixels(pt.x), DevicePixels(pt.y)));
        if self.dispatch_input(PlatformInput::MouseDown(MouseDownEvent {
            button,
            position: logical_point(pt.x as f32, pt.y as f32, self.state.scale_factor.get()),
            modifiers: current_modifiers(),
            click_count,
            first_mouse: false,
        })) == Some(0)
        {
            return Some(0);
        }
        if button == MouseButton::Left {
            match wparam.0 as u32 {
                HTMINBUTTON => self.state.nc_button_pressed.set(Some(HTMINBUTTON)),
                HTMAXBUTTON => self.state.nc_button_pressed.set(Some(HTMAXBUTTON)),
                HTCLOSE => self.state.nc_button_pressed.set(Some(HTCLOSE)),
                _ => return None,
            }
            return Some(0);
        }
        None
    }

    pub(super) fn handle_nc_mouse_up_msg(
        &self,
        handle: HWND,
        button: MouseButton,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> Option<isize> {
        let mut pt = POINT {
            x: lparam.signed_loword() as i32,
            y: lparam.signed_hiword() as i32,
        };
        unsafe {
            let _ = ScreenToClient(handle, &mut pt);
        }
        if self.dispatch_input(PlatformInput::MouseUp(MouseUpEvent {
            button,
            position: logical_point(pt.x as f32, pt.y as f32, self.state.scale_factor.get()),
            modifiers: current_modifiers(),
            click_count: 1,
        })) == Some(0)
        {
            return Some(0);
        }
        if button == MouseButton::Left {
            if let Some(last) = self.state.nc_button_pressed.take() {
                match (wparam.0 as u32, last) {
                    (HTMINBUTTON, HTMINBUTTON) if self.is_minimizable => {
                        unsafe {
                            let _ = ShowWindowAsync(handle, SW_MINIMIZE);
                        }
                        return Some(0);
                    }
                    (HTMAXBUTTON, HTMAXBUTTON) if self.is_resizable => {
                        let cmd = if self.state.is_maximized() {
                            SW_NORMAL
                        } else {
                            SW_MAXIMIZE
                        };
                        unsafe {
                            let _ = ShowWindowAsync(handle, cmd);
                        }
                        return Some(0);
                    }
                    (HTCLOSE, HTCLOSE) => {
                        unsafe {
                            let _ = post_message(Some(handle), WM_CLOSE, WPARAM(0), LPARAM(0));
                        }
                        return Some(0);
                    }
                    _ => {}
                }
            }
        }
        None
    }

    pub(super) fn handle_drop_files_msg(&self, _handle: HWND, wparam: WPARAM) -> Option<isize> {
        let hdrop = HDROP(wparam.0 as *mut _);
        let mut pt = POINT::default();
        unsafe {
            let _ = DragQueryPoint(hdrop, &mut pt);
        }
        let mut paths: SmallVec<[PathBuf; 2]> = SmallVec::new();
        with_file_names(hdrop, |name| paths.push(PathBuf::from(name)));
        unsafe { DragFinish(hdrop) };
        if paths.is_empty() {
            return Some(0);
        }
        let pos = logical_point(pt.x as f32, pt.y as f32, self.state.scale_factor.get());
        let _ = self.dispatch_input(PlatformInput::FileDrop(FileDropEvent::Entered {
            position: pos,
            paths: ExternalPaths(paths),
        }));
        let _ = self.dispatch_input(PlatformInput::FileDrop(FileDropEvent::Submit {
            position: pos,
        }));
        Some(0)
    }
}

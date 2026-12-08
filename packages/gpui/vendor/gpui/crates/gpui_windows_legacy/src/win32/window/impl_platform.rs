/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::num::NonZeroIsize;
use std::rc::Rc;
use std::sync::Arc;

use futures::channel::oneshot;
use gpui::{
    Bounds, Capslock, DispatchEventResult, GpuSpecs, Modifiers, Pixels, PlatformAtlas,
    PlatformDisplay, PlatformInput, PlatformInputHandler, PlatformWindow, Point, PromptButton,
    PromptLevel, RequestFrameOptions, Scene, Size, WindowAppearance, WindowBackgroundAppearance,
    WindowBounds, WindowControlArea,
};
use raw_window_handle as rwh;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, InvalidateRect, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
    ScreenToClient,
};
use windows::Win32::System::Diagnostics::Debug::MessageBeep;
use windows::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    GWL_STYLE, GetCursorPos, GetWindowRect, HWND_TOP, MB_OK, SW_MAXIMIZE,
    SW_MINIMIZE, SW_RESTORE, SW_SHOW, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOOWNERZORDER, SWP_NOZORDER, SetForegroundWindow, SetWindowPos, SetWindowTextW, ShowWindow,
    WINDOW_STYLE, WS_OVERLAPPEDWINDOW,
};
use windows::core::PCWSTR;

use crate::renderer::LegacyRenderer;

use super::super::dialogs::prompt_message_box;
use super::super::keyboard::{current_capslock, current_modifiers};
use super::super::util::{
    get_module_handle, get_window_long, logical_point, set_window_long, to_wide_null,
};
use super::{FullscreenRestore, LegacyWindowsWindow};

impl rwh::HasWindowHandle for LegacyWindowsWindow {
    fn window_handle(&self) -> std::result::Result<rwh::WindowHandle<'_>, rwh::HandleError> {
        let hwnd = NonZeroIsize::new(self.0.hwnd.0 as isize).ok_or(rwh::HandleError::Unavailable)?;
        let mut handle = rwh::Win32WindowHandle::new(hwnd);
        handle.hinstance = NonZeroIsize::new(get_module_handle().0 as isize);
        Ok(unsafe { rwh::WindowHandle::borrow_raw(rwh::RawWindowHandle::Win32(handle)) })
    }
}

impl rwh::HasDisplayHandle for LegacyWindowsWindow {
    fn display_handle(&self) -> std::result::Result<rwh::DisplayHandle<'_>, rwh::HandleError> {
        Ok(unsafe {
            rwh::DisplayHandle::borrow_raw(rwh::RawDisplayHandle::Windows(
                rwh::WindowsDisplayHandle::new(),
            ))
        })
    }
}

impl PlatformWindow for LegacyWindowsWindow {
    fn bounds(&self) -> Bounds<Pixels> {
        Bounds {
            origin: self.0.state.origin.get(),
            size: self.0.state.logical_size.get(),
        }
    }

    fn is_maximized(&self) -> bool {
        self.0.state.is_maximized()
    }

    fn window_bounds(&self) -> WindowBounds {
        self.0.state.window_bounds()
    }

    fn content_size(&self) -> Size<Pixels> {
        self.0.state.logical_size.get()
    }

    fn resize(&mut self, new_size: Size<Pixels>) {
        let scale = self.0.state.scale_factor.get();
        let dev = new_size.to_device_pixels(scale);
        let w = dev.width.0 + self.0.state.border_offset.width_offset.get();
        let h = dev.height.0 + self.0.state.border_offset.height_offset.get();
        unsafe {
            let _ = SetWindowPos(
                self.0.hwnd,
                None,
                0,
                0,
                w.max(1),
                h.max(1),
                SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }

    fn scale_factor(&self) -> f32 {
        self.0.state.scale_factor.get()
    }

    fn appearance(&self) -> WindowAppearance {
        self.0.state.appearance.get()
    }

    fn display(&self) -> Option<Rc<dyn PlatformDisplay>> {
        Some(Rc::new(self.0.state.display.get()))
    }

    fn mouse_position(&self) -> Point<Pixels> {
        let mut pt = POINT::default();
        unsafe {
            let _ = GetCursorPos(&mut pt);
            let _ = ScreenToClient(self.0.hwnd, &mut pt);
        }
        logical_point(pt.x as f32, pt.y as f32, self.0.state.scale_factor.get())
    }

    fn modifiers(&self) -> Modifiers {
        current_modifiers()
    }

    fn capslock(&self) -> Capslock {
        current_capslock()
    }

    fn set_input_handler(&mut self, input_handler: PlatformInputHandler) {
        self.0.state.input_handler.set(Some(input_handler));
    }

    fn take_input_handler(&mut self) -> Option<PlatformInputHandler> {
        self.0.state.input_handler.take()
    }

    fn prompt(
        &self,
        level: PromptLevel,
        msg: &str,
        detail: Option<&str>,
        answers: &[PromptButton],
    ) -> Option<oneshot::Receiver<usize>> {
        prompt_message_box(self.0.hwnd, level, msg, detail, answers)
    }

    fn activate(&self) {
        unsafe {
            let _ = ShowWindow(self.0.hwnd, SW_SHOW);
            let _ = SetForegroundWindow(self.0.hwnd);
        }
    }

    fn is_active(&self) -> bool {
        unsafe { GetActiveWindow() == self.0.hwnd }
    }

    fn is_hovered(&self) -> bool {
        self.0.state.hovered.get()
    }

    fn background_appearance(&self) -> WindowBackgroundAppearance {
        self.0.state.background_appearance.get()
    }

    fn set_title(&mut self, title: &str) {
        *self.0.state.title.borrow_mut() = title.to_string();
        let wide = to_wide_null(title);
        unsafe {
            let _ = SetWindowTextW(self.0.hwnd, PCWSTR(wide.as_ptr()));
        }
    }

    fn get_title(&self) -> String {
        self.0.state.title.borrow().clone()
    }

    fn set_background_appearance(&self, background_appearance: WindowBackgroundAppearance) {
        self.0.state.background_appearance.set(background_appearance);
    }

    fn minimize(&self) {
        unsafe {
            let _ = ShowWindow(self.0.hwnd, SW_MINIMIZE);
        }
    }

    fn zoom(&self) {
        let cmd = if self.0.state.is_maximized() {
            SW_RESTORE
        } else {
            SW_MAXIMIZE
        };
        unsafe {
            let _ = ShowWindow(self.0.hwnd, cmd);
        }
    }

    fn toggle_fullscreen(&self) {
        let hwnd = self.0.hwnd;
        if let Some(restore) = self.0.state.fullscreen.take() {
            unsafe {
                set_window_long(hwnd, GWL_STYLE, restore.style.0 as isize);
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    restore.rect.left,
                    restore.rect.top,
                    restore.rect.right - restore.rect.left,
                    restore.rect.bottom - restore.rect.top,
                    SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
                );
            }
        } else {
            let style = WINDOW_STYLE(unsafe { get_window_long(hwnd, GWL_STYLE) } as u32);
            let mut rect = RECT::default();
            let _ = unsafe { GetWindowRect(hwnd, &mut rect) };
            self.0.state.fullscreen_restore_bounds.set(self.bounds());
            self.0
                .state
                .fullscreen
                .set(Some(FullscreenRestore { style, rect }));
            let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
                let m = info.rcMonitor;
                unsafe {
                    set_window_long(hwnd, GWL_STYLE, (style & !WS_OVERLAPPEDWINDOW).0 as isize);
                    let _ = SetWindowPos(
                        hwnd,
                        Some(HWND_TOP),
                        m.left,
                        m.top,
                        m.right - m.left,
                        m.bottom - m.top,
                        SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
                    );
                }
            }
        }
    }

    fn is_fullscreen(&self) -> bool {
        self.0.state.is_fullscreen()
    }

    fn on_request_frame(&self, callback: Box<dyn FnMut(RequestFrameOptions)>) {
        self.0.state.callbacks.request_frame.set(Some(callback));
    }

    fn on_input(&self, callback: Box<dyn FnMut(PlatformInput) -> DispatchEventResult>) {
        self.0.state.callbacks.input.set(Some(callback));
    }

    fn on_active_status_change(&self, callback: Box<dyn FnMut(bool)>) {
        self.0.state.callbacks.active_status_change.set(Some(callback));
    }

    fn on_hover_status_change(&self, callback: Box<dyn FnMut(bool)>) {
        self.0.state.callbacks.hovered_status_change.set(Some(callback));
    }

    fn on_resize(&self, callback: Box<dyn FnMut(Size<Pixels>, f32)>) {
        self.0.state.callbacks.resize.set(Some(callback));
    }

    fn on_moved(&self, callback: Box<dyn FnMut()>) {
        self.0.state.callbacks.moved.set(Some(callback));
    }

    fn on_should_close(&self, callback: Box<dyn FnMut() -> bool>) {
        self.0.state.callbacks.should_close.set(Some(callback));
    }

    fn on_hit_test_window_control(&self, callback: Box<dyn FnMut() -> Option<WindowControlArea>>) {
        self.0
            .state
            .callbacks
            .hit_test_window_control
            .set(Some(callback));
    }

    fn on_close(&self, callback: Box<dyn FnOnce()>) {
        self.0.state.callbacks.close.set(Some(callback));
    }

    fn on_appearance_changed(&self, callback: Box<dyn FnMut()>) {
        self.0.state.callbacks.appearance_changed.set(Some(callback));
    }

    fn draw(&self, scene: &Scene) {
        let target_hdc = self.0.state.paint_hdc.get();
        self.0
            .state
            .renderer
            .borrow_mut()
            .draw_and_present(scene, target_hdc);
        self.0.state.drew_this_paint.set(true);
    }

    fn schedule_frame(&self) {
        unsafe {
            let _ = InvalidateRect(Some(self.0.hwnd), None, false);
        }
    }

    fn sprite_atlas(&self) -> Arc<dyn PlatformAtlas> {
        self.0.state.renderer.borrow().sprite_atlas()
    }

    fn is_subpixel_rendering_supported(&self) -> bool {
        self.0.state.renderer.borrow().is_subpixel_rendering_supported()
    }

    fn get_raw_handle(&self) -> HWND {
        self.0.hwnd
    }

    fn gpu_specs(&self) -> Option<GpuSpecs> {
        Some(self.0.state.renderer.borrow().gpu_specs())
    }

    fn update_ime_position(&self, bounds: Bounds<Pixels>) {
        let scale = self.0.state.scale_factor.get();
        let caret = POINT {
            x: (bounds.origin.x.as_f32() * scale) as i32,
            y: (bounds.origin.y.as_f32() * scale) as i32
                + ((bounds.size.height.as_f32() * scale) as i32 / 2),
        };
        self.0.update_ime_caret(self.0.hwnd, caret);
    }

    fn play_system_bell(&self) {
        unsafe {
            let _ = MessageBeep(MB_OK);
        }
    }
}

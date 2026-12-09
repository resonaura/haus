/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use anyhow::Result;
use gpui::{
    AnyWindowHandle, Bounds, Capslock, DevicePixels, DispatchEventResult, ForegroundExecutor,
    Modifiers, Pixels, PlatformInput, PlatformInputHandler, Point, PriorityQueueReceiver,
    RequestFrameOptions, RunnableVariant, Size, WindowAppearance, WindowBackgroundAppearance,
    WindowBounds, WindowControlArea, size,
};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::HDC;
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetWindowPlacement, GetWindowRect, HCURSOR, IsZoomed, SW_SHOWMAXIMIZED,
    WINDOW_STYLE, WINDOWPLACEMENT,
};

use crate::renderer::WindowRenderer;

use super::super::display::LegacyDisplay;
use super::super::events::{ClickState, DrawCoordinator};
use super::super::util::logical_point;
use super::super::vsync::FrameSignal;

#[derive(Default)]
pub(crate) struct WindowCallbacks {
    pub(crate) request_frame: Cell<Option<Box<dyn FnMut(RequestFrameOptions)>>>,
    pub(crate) input: Cell<Option<Box<dyn FnMut(PlatformInput) -> DispatchEventResult>>>,
    pub(crate) active_status_change: Cell<Option<Box<dyn FnMut(bool)>>>,
    pub(crate) hovered_status_change: Cell<Option<Box<dyn FnMut(bool)>>>,
    pub(crate) resize: Cell<Option<Box<dyn FnMut(Size<Pixels>, f32)>>>,
    pub(crate) moved: Cell<Option<Box<dyn FnMut()>>>,
    pub(crate) should_close: Cell<Option<Box<dyn FnMut() -> bool>>>,
    pub(crate) hit_test_window_control: Cell<Option<Box<dyn FnMut() -> Option<WindowControlArea>>>>,
    pub(crate) close: Cell<Option<Box<dyn FnOnce()>>>,
    pub(crate) appearance_changed: Cell<Option<Box<dyn FnMut()>>>,
}

#[derive(Debug, Default, Clone)]
pub(crate) struct WindowBorderOffset {
    pub(crate) width_offset: Cell<i32>,
    pub(crate) height_offset: Cell<i32>,
}

impl WindowBorderOffset {
    pub(crate) fn update(&self, hwnd: HWND) -> Result<()> {
        let mut window_rect = RECT::default();
        let mut client_rect = RECT::default();
        unsafe {
            GetWindowRect(hwnd, &mut window_rect)?;
            GetClientRect(hwnd, &mut client_rect)?;
        }
        self.width_offset
            .set((window_rect.right - window_rect.left) - (client_rect.right - client_rect.left));
        self.height_offset
            .set((window_rect.bottom - window_rect.top) - (client_rect.bottom - client_rect.top));
        Ok(())
    }
}

#[derive(Clone, Copy)]
pub(super) struct FullscreenRestore {
    pub(super) style: WINDOW_STYLE,
    pub(super) rect: RECT,
}

pub(crate) struct LegacyWindowState {
    pub(crate) hwnd: HWND,
    pub(crate) origin: Cell<Point<Pixels>>,
    pub(crate) logical_size: Cell<Size<Pixels>>,
    pub(crate) min_size: Option<Size<Pixels>>,
    pub(crate) fullscreen_restore_bounds: Cell<Bounds<Pixels>>,
    pub(crate) border_offset: WindowBorderOffset,
    pub(crate) appearance: Cell<WindowAppearance>,
    pub(crate) background_appearance: Cell<WindowBackgroundAppearance>,
    pub(crate) scale_factor: Cell<f32>,
    pub(crate) restore_from_minimized: Cell<Option<Box<dyn FnMut(RequestFrameOptions)>>>,
    pub(crate) callbacks: WindowCallbacks,
    pub(crate) input_handler: Cell<Option<PlatformInputHandler>>,
    pub(crate) ime_enabled: Cell<bool>,
    #[cfg_attr(feature = "target-win95", allow(dead_code))]
    pub(crate) pending_surrogate: Cell<Option<u16>>,
    #[cfg(feature = "target-win95")]
    pub(crate) pending_dbcs_lead: Cell<Option<u8>>,
    pub(crate) dead_key_pending: Cell<bool>,
    pub(crate) last_reported_modifiers: Cell<Option<Modifiers>>,
    pub(crate) last_reported_capslock: Cell<Option<Capslock>>,
    pub(crate) hovered: Cell<bool>,
    pub(crate) renderer: RefCell<WindowRenderer>,
    pub(crate) paint_hdc: Cell<Option<HDC>>,
    pub(crate) drew_this_paint: Cell<bool>,
    pub(crate) force_render_pending: Cell<bool>,
    pub(crate) click_state: ClickState,
    pub(crate) current_cursor: Cell<Option<HCURSOR>>,
    pub(crate) cursor_visible: Arc<AtomicBool>,
    pub(crate) nc_button_pressed: Cell<Option<u32>>,
    pub(crate) display: Cell<LegacyDisplay>,
    pub(crate) draw_coordinator: Rc<DrawCoordinator>,
    pub(crate) frame_signal: Arc<FrameSignal>,
    pub(super) fullscreen: Cell<Option<FullscreenRestore>>,
    pub(super) title: RefCell<String>,
}

impl LegacyWindowState {
    pub(crate) fn is_fullscreen(&self) -> bool {
        self.fullscreen.get().is_some()
    }

    pub(crate) fn is_maximized(&self) -> bool {
        !self.is_fullscreen() && unsafe { IsZoomed(self.hwnd) }.as_bool()
    }

    pub(super) fn window_bounds(&self) -> WindowBounds {
        if self.is_fullscreen() {
            return WindowBounds::Fullscreen(self.fullscreen_restore_bounds.get());
        }
        let mut placement = WINDOWPLACEMENT {
            length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        let _ = unsafe { GetWindowPlacement(self.hwnd, &mut placement) };
        let scale = self.scale_factor.get();
        let rect = placement.rcNormalPosition;
        let width_off = self.border_offset.width_offset.get();
        let height_off = self.border_offset.height_offset.get();
        let left_off = width_off / 2;
        let top_off = height_off / 2;
        let client_w = (rect.right - rect.left - width_off).max(1);
        let client_h = (rect.bottom - rect.top - height_off).max(1);
        let bounds = Bounds {
            origin: logical_point(
                (rect.left + left_off) as f32,
                (rect.top + top_off) as f32,
                scale,
            ),
            size: size(DevicePixels(client_w), DevicePixels(client_h)).to_pixels(scale),
        };
        if placement.showCmd == SW_SHOWMAXIMIZED.0 as u32 {
            WindowBounds::Maximized(bounds)
        } else {
            WindowBounds::Windowed(bounds)
        }
    }
}

pub(crate) struct LegacyWindowInner {
    pub(crate) hwnd: HWND,
    pub(crate) state: LegacyWindowState,
    pub(crate) handle: AnyWindowHandle,
    pub(crate) hide_title_bar: bool,
    pub(crate) is_movable: bool,
    pub(crate) is_resizable: bool,
    pub(crate) is_minimizable: bool,
    pub(crate) executor: ForegroundExecutor,
    pub(crate) validation_number: usize,
    pub(crate) main_receiver: PriorityQueueReceiver<RunnableVariant>,
    pub(crate) platform_window_handle: HWND,
    pub(crate) parent_hwnd: Option<HWND>,
    pub(crate) wheel_scroll_lines: Cell<u32>,
    pub(crate) wheel_scroll_chars: Cell<u32>,
    #[cfg(feature = "target-win95")]
    pub(crate) msh_mousewheel_msg: u32,
}

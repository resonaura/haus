/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

mod impl_platform;
mod state;

pub(crate) use self::state::{LegacyWindowInner, LegacyWindowState};
use self::state::{FullscreenRestore, WindowBorderOffset, WindowCallbacks};

use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Once};

use anyhow::{Context as _, Result};
use gpui::{
    AnyWindowHandle, Bounds, DevicePixels, ForegroundExecutor, PlatformDisplay,
    PriorityQueueReceiver, RunnableVariant, WindowBackgroundAppearance, WindowKind, WindowParams,
    size,
};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::CreateSolidBrush;
use windows::Win32::UI::Shell::DragAcceptFiles;
use windows::Win32::UI::WindowsAndMessaging::{
    CS_HREDRAW, CS_VREDRAW, CW_USEDEFAULT, DestroyWindow, GWLP_USERDATA, GetClientRect, HCURSOR,
    HICON, SPI_GETWHEELSCROLLCHARS, SPI_GETWHEELSCROLLLINES, SW_SHOW, SW_SHOWNOACTIVATE,
    SWP_NOACTIVATE, SWP_NOZORDER, SetForegroundWindow, SetWindowPos, ShowWindow, WM_NCCREATE,
    WM_NCDESTROY, WS_CAPTION, WS_EX_ACCEPTFILES, WS_EX_APPWINDOW, WS_MAXIMIZEBOX, WS_MINIMIZEBOX,
    WS_OVERLAPPEDWINDOW, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
};
#[cfg(feature = "target-win95")]
use windows::Win32::UI::WindowsAndMessaging::{
    CREATESTRUCTA, CreateWindowExA, RegisterClassA, RegisterWindowMessageA, WNDCLASSA,
};
#[cfg(feature = "target-win95")]
use windows::core::PCSTR;
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::WindowsAndMessaging::{
    CREATESTRUCTW, CreateWindowExW, RegisterClassW, WNDCLASSW,
};
#[cfg(not(feature = "target-win95"))]
use windows::core::{PCWSTR, w};

use crate::renderer::{LegacyRenderer, WindowRenderer};

use super::display::LegacyDisplay;
use super::dpi::{USER_DEFAULT_SCREEN_DPI, dpi_for_window, try_configure_dwm_dark_mode};
use super::events::{ClickState, DrawCoordinator, notify_frame_changed};
use super::util::{
    WM_GPUI_FORCE_UPDATE_WINDOW, def_window_proc, get_module_handle, get_window_long,
    logical_point, post_message, set_window_long, system_appearance, system_parameters_info,
};
use super::vsync::FrameSignal;
#[cfg(not(feature = "target-win95"))]
use super::util::to_wide_null;
#[cfg(feature = "target-win95")]
use super::util::utf8_to_acp_null;

#[cfg(not(feature = "target-win95"))]
const WINDOW_CLASS_NAME: PCWSTR = w!("Haus::LegacyWindow");
#[cfg(feature = "target-win95")]
const WINDOW_CLASS_NAME_A: PCSTR = PCSTR(c"Haus::LegacyWindow".as_ptr().cast());

pub(crate) struct WindowCreationContext {
    pub(crate) icon: HICON,
    pub(crate) executor: ForegroundExecutor,
    pub(crate) current_cursor: Option<HCURSOR>,
    pub(crate) cursor_visible: Arc<AtomicBool>,
    pub(crate) validation_number: usize,
    pub(crate) main_receiver: PriorityQueueReceiver<RunnableVariant>,
    pub(crate) platform_window_handle: HWND,
    pub(crate) draw_coordinator: Rc<DrawCoordinator>,
    pub(crate) frame_signal: Arc<FrameSignal>,
}

struct CreateParams {
    handle: AnyWindowHandle,
    options: WindowParams,
    ctx: WindowCreationContext,
    display: LegacyDisplay,
    parent_hwnd: Option<HWND>,
    inner: Option<Result<Rc<LegacyWindowInner>>>,
}

pub(crate) struct LegacyWindowsWindow(pub(crate) Rc<LegacyWindowInner>);

impl LegacyWindowsWindow {
    pub(crate) fn new(
        handle: AnyWindowHandle,
        options: WindowParams,
        ctx: WindowCreationContext,
    ) -> Result<Self> {
        register_window_class(ctx.icon);

        let display = options
            .display_id
            .and_then(LegacyDisplay::find_by_id)
            .or_else(LegacyDisplay::primary_monitor)
            .context("No Win32 monitor found")?;

        let hide_title_bar = options
            .titlebar
            .as_ref()
            .is_some_and(|t| t.appears_transparent);

        let mut style = match options.kind {
            WindowKind::PopUp | WindowKind::AnchoredPopup(_) => WS_POPUP,
            _ => {
                let mut s = WS_OVERLAPPEDWINDOW;
                if !options.is_resizable {
                    s &= !(WS_THICKFRAME | WS_MAXIMIZEBOX);
                }
                if !options.is_minimizable {
                    s &= !WS_MINIMIZEBOX;
                }
                if hide_title_bar {
                    s |= WS_CAPTION | WS_SYSMENU;
                }
                s
            }
        };
        if options.kind == WindowKind::Floating {
            style &= !(WS_MINIMIZEBOX | WS_MAXIMIZEBOX);
        }

        // Classic NT 5.1 extended styles ONLY — never WS_EX_NOREDIRECTIONBITMAP.
        let ex_style = match options.kind {
            WindowKind::PopUp | WindowKind::AnchoredPopup(_) => WS_EX_ACCEPTFILES,
            _ => WS_EX_APPWINDOW | WS_EX_ACCEPTFILES,
        };

        let title = options
            .titlebar
            .as_ref()
            .and_then(|t| t.title.as_deref())
            .unwrap_or("Haus");

        let show = options.show;
        let focus = options.focus;
        let target_bounds = if display.check_given_bounds(options.bounds) {
            options.bounds
        } else {
            display.default_bounds()
        };

        #[cfg(feature = "target-win95")]
        let title_a = utf8_to_acp_null(title);
        #[cfg(not(feature = "target-win95"))]
        let title_w = to_wide_null(title);

        let mut create_params = CreateParams {
            handle,
            options,
            ctx,
            display,
            parent_hwnd: None,
            inner: None,
        };

        #[cfg(feature = "target-win95")]
        let hwnd = unsafe {
            CreateWindowExA(
                ex_style,
                WINDOW_CLASS_NAME_A,
                PCSTR(title_a.as_ptr()),
                style,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                None,
                None,
                Some(get_module_handle().into()),
                Some((&mut create_params as *mut CreateParams).cast()),
            )
        }
        .context("CreateWindowExA failed for LegacyWindowsWindow")?;

        #[cfg(not(feature = "target-win95"))]
        let hwnd = unsafe {
            CreateWindowExW(
                ex_style,
                WINDOW_CLASS_NAME,
                PCWSTR(title_w.as_ptr()),
                style,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                None,
                None,
                Some(get_module_handle().into()),
                Some((&mut create_params as *mut CreateParams).cast()),
            )
        }
        .context("CreateWindowExW failed for LegacyWindowsWindow")?;

        let inner = create_params
            .inner
            .take()
            .context("WM_NCCREATE did not initialize LegacyWindowInner")??;

        unsafe {
            DragAcceptFiles(hwnd, true);
        }

        inner.state.border_offset.update(hwnd)?;
        let scale = display.scale_factor();
        inner.state.scale_factor.set(scale);
        let phys_bounds = target_bounds.to_device_pixels(scale);
        let w_off = inner.state.border_offset.width_offset.get();
        let h_off = inner.state.border_offset.height_offset.get();
        let mut win_w = (phys_bounds.size.width.0 + w_off).max(64);
        let mut win_h = (phys_bounds.size.height.0 + h_off).max(64);
        let mut win_x = phys_bounds.origin.x.0 - w_off / 2;
        let mut win_y = phys_bounds.origin.y.0 - h_off / 2;
        if let Some((_, work)) = LegacyDisplay::monitor_rects_for_window(hwnd) {
            let work_w = (work.right - work.left).max(64);
            let work_h = (work.bottom - work.top).max(64);
            win_w = win_w.min(work_w);
            win_h = win_h.min(work_h);
            win_x = win_x.clamp(work.left, (work.right - win_w).max(work.left));
            win_y = win_y.clamp(work.top, (work.bottom - win_h).max(work.top));
        }

        unsafe {
            let _ = SetWindowPos(
                hwnd,
                None,
                win_x,
                win_y,
                win_w,
                win_h,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }

        let mut client_rect = RECT::default();
        if unsafe { GetClientRect(hwnd, &mut client_rect) }.is_ok() {
            let cw = (client_rect.right - client_rect.left).max(1);
            let ch = (client_rect.bottom - client_rect.top).max(1);
            let dev_size = size(DevicePixels(cw), DevicePixels(ch));
            inner.state.logical_size.set(dev_size.to_pixels(scale));
            inner.state.renderer.borrow_mut().resize(dev_size);
        }

        try_configure_dwm_dark_mode(hwnd, inner.state.appearance.get());

        if show {
            let cmd = if focus { SW_SHOW } else { SW_SHOWNOACTIVATE };
            unsafe {
                let _ = ShowWindow(hwnd, cmd);
            }
            if focus {
                unsafe {
                    let _ = SetForegroundWindow(hwnd);
                }
            }
        }

        Ok(Self(inner))
    }
}

impl Drop for LegacyWindowsWindow {
    fn drop(&mut self) {
        let hwnd = self.0.hwnd;
        unsafe {
            let _ = DestroyWindow(hwnd);
        }
    }
}

fn register_window_class(icon: HICON) {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        #[cfg(feature = "target-win95")]
        {
            let wc = WNDCLASSA {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(window_procedure),
                hInstance: get_module_handle().into(),
                hIcon: icon,
                hbrBackground: unsafe { CreateSolidBrush(COLORREF(0x0010_1214)) },
                lpszClassName: WINDOW_CLASS_NAME_A,
                ..Default::default()
            };
            unsafe { RegisterClassA(&wc) };
        }
        #[cfg(not(feature = "target-win95"))]
        {
            let wc = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(window_procedure),
                hInstance: get_module_handle().into(),
                hIcon: icon,
                hbrBackground: unsafe { CreateSolidBrush(COLORREF(0x0010_1214)) },
                lpszClassName: WINDOW_CLASS_NAME,
                ..Default::default()
            };
            unsafe { RegisterClassW(&wc) };
        }
    });
}

unsafe extern "system" fn window_procedure(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_NCCREATE {
        #[cfg(feature = "target-win95")]
        let (x, y, cx, cy, lp_create) = {
            let cs = unsafe { &*(lparam.0 as *const CREATESTRUCTA) };
            (cs.x, cs.y, cs.cx, cs.cy, cs.lpCreateParams)
        };
        #[cfg(not(feature = "target-win95"))]
        let (x, y, cx, cy, lp_create) = {
            let cs = unsafe { &*(lparam.0 as *const CREATESTRUCTW) };
            (cs.x, cs.y, cs.cx, cs.cy, cs.lpCreateParams)
        };
        let params = unsafe { &mut *(lp_create as *mut CreateParams) };
        match init_window_inner(params, hwnd, x, y, cx, cy) {
            Ok(inner) => {
                let weak = Box::new(Rc::downgrade(&inner));
                unsafe { set_window_long(hwnd, GWLP_USERDATA, Box::into_raw(weak) as isize) };
                params.inner = Some(Ok(inner));
                return unsafe { def_window_proc(hwnd, msg, wparam, lparam) };
            }
            Err(err) => {
                params.inner = Some(Err(err));
                return LRESULT(0);
            }
        }
    }

    let ptr = unsafe { get_window_long(hwnd, GWLP_USERDATA) } as *mut Weak<LegacyWindowInner>;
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

fn init_window_inner(
    params: &mut CreateParams,
    hwnd: HWND,
    cs_x: i32,
    cs_y: i32,
    cs_cx: i32,
    cs_cy: i32,
) -> Result<Rc<LegacyWindowInner>> {
    let scale = (dpi_for_window(hwnd) as f32) / (USER_DEFAULT_SCREEN_DPI as f32);
    let origin = logical_point(cs_x as f32, cs_y as f32, scale);
    let logical_size =
        size(DevicePixels(cs_cx.max(1)), DevicePixels(cs_cy.max(1))).to_pixels(scale);
    let appearance = system_appearance();
    let title = params
        .options
        .titlebar
        .as_ref()
        .and_then(|t| t.title.as_deref())
        .unwrap_or("Haus")
        .to_string();
    let hide_title_bar = params
        .options
        .titlebar
        .as_ref()
        .is_some_and(|t| t.appears_transparent);

    let mut wheel_lines = 3u32;
    let mut wheel_chars = 3u32;
    unsafe {
        let _ = system_parameters_info(
            SPI_GETWHEELSCROLLLINES,
            (&mut wheel_lines as *mut u32).cast(),
        );
        let _ = system_parameters_info(
            SPI_GETWHEELSCROLLCHARS,
            (&mut wheel_chars as *mut u32).cast(),
        );
    }

    let state = LegacyWindowState {
        hwnd,
        origin: Cell::new(origin),
        logical_size: Cell::new(logical_size),
        min_size: params.options.window_min_size,
        fullscreen_restore_bounds: Cell::new(Bounds {
            origin,
            size: logical_size,
        }),
        border_offset: WindowBorderOffset::default(),
        appearance: Cell::new(appearance),
        background_appearance: Cell::new(WindowBackgroundAppearance::Opaque),
        scale_factor: Cell::new(scale),
        restore_from_minimized: Cell::new(None),
        callbacks: WindowCallbacks::default(),
        input_handler: Cell::new(None),
        ime_enabled: Cell::new(true),
        pending_surrogate: Cell::new(None),
        #[cfg(feature = "target-win95")]
        pending_dbcs_lead: Cell::new(None),
        dead_key_pending: Cell::new(false),
        last_reported_modifiers: Cell::new(None),
        last_reported_capslock: Cell::new(None),
        hovered: Cell::new(false),
        renderer: RefCell::new(WindowRenderer::new(
            hwnd,
            cs_cx.max(1) as u32,
            cs_cy.max(1) as u32,
        )),
        paint_hdc: Cell::new(None),
        drew_this_paint: Cell::new(false),
        force_render_pending: Cell::new(false),
        click_state: ClickState::new(),
        current_cursor: Cell::new(params.ctx.current_cursor),
        cursor_visible: params.ctx.cursor_visible.clone(),
        nc_button_pressed: Cell::new(None),
        display: Cell::new(params.display),
        draw_coordinator: params.ctx.draw_coordinator.clone(),
        frame_signal: params.ctx.frame_signal.clone(),
        fullscreen: Cell::new(None),
        title: RefCell::new(title),
    };

    if hide_title_bar {
        notify_frame_changed(hwnd);
    }

    #[cfg(feature = "target-win95")]
    let msh_mousewheel_msg =
        unsafe { RegisterWindowMessageA(PCSTR(c"MSH_MOUSEWHEEL".as_ptr().cast())) };

    Ok(Rc::new(LegacyWindowInner {
        hwnd,
        state,
        handle: params.handle,
        hide_title_bar,
        is_movable: params.options.is_movable,
        is_resizable: params.options.is_resizable,
        is_minimizable: params.options.is_minimizable,
        executor: params.ctx.executor.clone(),
        validation_number: params.ctx.validation_number,
        main_receiver: params.ctx.main_receiver.clone(),
        platform_window_handle: params.ctx.platform_window_handle,
        parent_hwnd: params.parent_hwnd,
        wheel_scroll_lines: Cell::new(wheel_lines.max(1)),
        wheel_scroll_chars: Cell::new(wheel_chars.max(1)),
        #[cfg(feature = "target-win95")]
        msh_mousewheel_msg,
    }))
}

pub(crate) fn window_from_hwnd(hwnd: HWND) -> Option<Rc<LegacyWindowInner>> {
    if hwnd.is_invalid() {
        return None;
    }
    let ptr = unsafe { get_window_long(hwnd, GWLP_USERDATA) } as *mut Weak<LegacyWindowInner>;
    if ptr.is_null() {
        None
    } else {
        unsafe { &*ptr }.upgrade()
    }
}

#[allow(dead_code)]
pub(crate) fn request_force_redraw(hwnd: HWND) {
    unsafe {
        let _ = post_message(Some(hwnd), WM_GPUI_FORCE_UPDATE_WINDOW, WPARAM(0), LPARAM(0));
    }
}

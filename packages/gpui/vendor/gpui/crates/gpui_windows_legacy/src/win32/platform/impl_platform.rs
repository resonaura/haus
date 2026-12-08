/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::{Result, anyhow};
use futures::channel::oneshot;
use gpui::{
    Action, AnyWindowHandle, BackgroundExecutor, ClipboardItem, CursorStyle, ForegroundExecutor,
    Keymap, Menu, MenuItem, OwnedMenu, PathPromptOptions, Platform, PlatformDisplay,
    PlatformKeyboardLayout, PlatformKeyboardMapper, PlatformTextSystem, PlatformWindow,
    SystemNotification, SystemNotificationResponse, Task, ThermalState, WindowAppearance,
    WindowParams,
};
use gpui_util::ResultExt;
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetMessageW, MSG, PostQuitMessage, SetCursor, TranslateMessage,
};

use super::super::clipboard::{read_from_clipboard, write_to_clipboard};
use super::super::dialogs::{file_open_dialog, file_save_dialog};
use super::super::display::LegacyDisplay;
use super::super::keyboard::{LegacyKeyboardLayout, LegacyKeyboardMapper};
use super::super::notify::set_process_app_user_model_id;
use super::super::util::{
    WM_GPUI_CURSOR_STYLE_CHANGED, load_cursor, should_auto_hide_scrollbars, system_appearance,
};
use super::super::window::{LegacyWindowsWindow, WindowCreationContext, window_from_hwnd};
use super::LegacyWindowsPlatform;
use super::credentials::{delete_credential, read_credential, shell_open, write_credential};
use super::wndproc::translate_accelerator;

impl Platform for LegacyWindowsPlatform {
    fn background_executor(&self) -> BackgroundExecutor {
        self.background_executor.clone()
    }

    fn foreground_executor(&self) -> ForegroundExecutor {
        self.foreground_executor.clone()
    }

    fn text_system(&self) -> Arc<dyn PlatformTextSystem> {
        self.text_system.clone()
    }

    fn run(&self, on_finish_launching: Box<dyn 'static + FnOnce()>) {
        on_finish_launching();

        let stop_vsync = Arc::new(AtomicBool::new(false));
        let vsync_thread = (!self.headless)
            .then(|| self.spawn_vsync_thread(stop_vsync.clone()))
            .flatten();

        let mut msg = MSG::default();
        unsafe {
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                if translate_accelerator(&msg).is_none() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        }

        stop_vsync.store(true, Ordering::Release);
        if let Some(handle) = vsync_thread {
            let _ = handle.join();
        }
        self.inner.with_callback(|cb| &cb.quit, |quit| {
            let _ = quit();
        });
    }

    fn quit(&self) {
        self.foreground_executor()
            .spawn(async { unsafe { PostQuitMessage(0) } })
            .detach();
    }

    fn restart(&self, binary_path: Option<PathBuf>, arguments: Vec<OsString>) {
        let Some(app_path) = binary_path.or_else(|| self.app_path().log_err()) else {
            return;
        };
        // Native CreateProcessW restart via std::process::Command (zero PowerShell dependency on XP).
        self.foreground_executor
            .spawn(async move {
                match std::process::Command::new(&app_path).args(&arguments).spawn() {
                    Ok(_) => unsafe { PostQuitMessage(0) },
                    Err(err) => log::error!("Failed to restart {}: {err}", app_path.display()),
                }
            })
            .detach();
    }

    fn activate(&self, _ignoring_other_apps: bool) {}
    fn hide(&self) {}
    fn hide_other_apps(&self) {}
    fn unhide_other_apps(&self) {}

    fn displays(&self) -> Vec<Rc<dyn PlatformDisplay>> {
        LegacyDisplay::displays()
    }

    fn primary_display(&self) -> Option<Rc<dyn PlatformDisplay>> {
        LegacyDisplay::primary_monitor().map(|d| Rc::new(d) as Rc<dyn PlatformDisplay>)
    }

    fn active_window(&self) -> Option<AnyWindowHandle> {
        let active = unsafe { GetActiveWindow() };
        self.raw_window_handles
            .read()
            .iter()
            .find(|h| h.as_raw() == active)
            .and_then(|h| window_from_hwnd(h.as_raw()))
            .map(|inner| inner.handle)
    }

    fn open_window(
        &self,
        handle: AnyWindowHandle,
        options: WindowParams,
    ) -> Result<Box<dyn PlatformWindow>> {
        let ctx = WindowCreationContext {
            icon: self.icon,
            executor: self.foreground_executor.clone(),
            current_cursor: self.inner.current_cursor.get(),
            cursor_visible: self.inner.cursor_visible.clone(),
            validation_number: self.inner.validation_number,
            main_receiver: self.inner.main_receiver.borrow().clone(),
            platform_window_handle: self.handle,
            draw_coordinator: self.inner.draw_coordinator.clone(),
        };
        let window = LegacyWindowsWindow::new(handle, options, ctx)?;
        let raw = window.get_raw_handle();
        self.raw_window_handles.write().push(raw.into());
        Ok(Box::new(window))
    }

    fn window_appearance(&self) -> WindowAppearance {
        system_appearance()
    }

    fn open_url(&self, url: &str) {
        if url.is_empty() {
            return;
        }
        let target = url.to_string();
        self.background_executor
            .spawn(async move { shell_open(&target, None) })
            .detach();
    }

    fn on_open_urls(&self, callback: Box<dyn FnMut(Vec<String>)>) {
        self.inner.callbacks.open_urls.set(Some(callback));
    }

    fn register_url_scheme(&self, _url: &str) -> Task<Result<()>> {
        Task::ready(Err(anyhow!(
            "register_url_scheme unsupported on legacy Windows"
        )))
    }

    fn prompt_for_paths(
        &self,
        options: PathPromptOptions,
    ) -> oneshot::Receiver<Result<Option<Vec<PathBuf>>>> {
        let (tx, rx) = oneshot::channel();
        let owner = self.find_active_hwnd();
        self.foreground_executor
            .spawn(async move {
                let _ = tx.send(file_open_dialog(options, owner));
            })
            .detach();
        rx
    }

    fn prompt_for_new_path(
        &self,
        directory: &Path,
        suggested_name: Option<&str>,
    ) -> oneshot::Receiver<Result<Option<PathBuf>>> {
        let (tx, rx) = oneshot::channel();
        let owner = self.find_active_hwnd();
        let directory = directory.to_path_buf();
        let suggested = suggested_name.map(str::to_owned);
        self.foreground_executor
            .spawn(async move {
                let _ = tx.send(file_save_dialog(&directory, suggested.as_deref(), owner));
            })
            .detach();
        rx
    }

    fn can_select_mixed_files_and_dirs(&self) -> bool {
        false
    }

    fn reveal_path(&self, path: &Path) {
        if path.as_os_str().is_empty() {
            return;
        }
        let arg = format!("/select,\"{}\"", path.display());
        self.background_executor
            .spawn(async move { shell_open("explorer.exe", Some(&arg)) })
            .detach();
    }

    fn open_with_system(&self, path: &Path) {
        if path.as_os_str().is_empty() {
            return;
        }
        let target = path.to_string_lossy().into_owned();
        self.background_executor
            .spawn(async move { shell_open(&target, None) })
            .detach();
    }

    fn on_quit(&self, callback: Box<dyn FnMut() -> bool>) {
        self.inner.callbacks.quit.set(Some(callback));
    }

    fn on_reopen(&self, callback: Box<dyn FnMut()>) {
        self.inner.callbacks.reopen.set(Some(callback));
    }

    fn on_system_wake(&self, callback: Box<dyn FnMut()>) {
        self.inner.callbacks.system_wake.set(Some(callback));
    }

    fn set_menus(&self, menus: Vec<Menu>, _keymap: &Keymap) {
        *self.inner.menus.borrow_mut() = menus.into_iter().map(Menu::owned).collect();
    }

    fn get_menus(&self) -> Option<Vec<OwnedMenu>> {
        Some(self.inner.menus.borrow().clone())
    }

    fn set_dock_menu(&self, _menu: Vec<MenuItem>, _keymap: &Keymap) {}

    fn on_app_menu_action(&self, callback: Box<dyn FnMut(&dyn Action)>) {
        self.inner.callbacks.app_menu_action.set(Some(callback));
    }

    fn on_will_open_app_menu(&self, callback: Box<dyn FnMut()>) {
        self.inner.callbacks.will_open_app_menu.set(Some(callback));
    }

    fn on_validate_app_menu_command(&self, callback: Box<dyn FnMut(&dyn Action) -> bool>) {
        self.inner
            .callbacks
            .validate_app_menu_command
            .set(Some(callback));
    }

    fn thermal_state(&self) -> ThermalState {
        ThermalState::Nominal
    }

    fn on_thermal_state_change(&self, _callback: Box<dyn FnMut()>) {}

    fn set_app_identity(&self, identifier: &str, name: &str) {
        set_process_app_user_model_id(identifier);
        self.inner.notifier.borrow_mut().set_app_name(name);
    }

    fn show_system_notification(&self, notification: SystemNotification) {
        self.inner
            .notifier
            .borrow_mut()
            .show(self.handle, self.icon, notification);
    }

    fn dismiss_system_notification(&self, tag: &str) {
        self.inner
            .notifier
            .borrow_mut()
            .dismiss(self.handle, self.icon, tag);
    }

    fn on_system_notification_response(
        &self,
        callback: Box<dyn FnMut(SystemNotificationResponse)>,
    ) {
        self.inner
            .notifier
            .borrow_mut()
            .set_response_callback(callback);
    }

    fn compositor_name(&self) -> &'static str {
        "Win32-GDI-Legacy"
    }

    fn app_path(&self) -> Result<PathBuf> {
        Ok(std::env::current_exe()?)
    }

    fn path_for_auxiliary_executable(&self, name: &str) -> Result<PathBuf> {
        let exe_dir = self
            .app_path()?
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default();
        Ok(exe_dir.join(name))
    }

    fn set_cursor_style(&self, style: CursorStyle) {
        let hcursor = load_cursor(style);
        if self.inner.current_cursor.get().map(|c| c.0) != hcursor.map(|c| c.0) {
            self.post_to_all_windows(
                WM_GPUI_CURSOR_STYLE_CHANGED,
                WPARAM(0),
                LPARAM(hcursor.map_or(0, |c| c.0 as isize)),
            );
            self.inner.current_cursor.set(hcursor);
        }
    }

    fn hide_cursor_until_mouse_moves(&self) {
        if !self.inner.cursor_visible.swap(false, Ordering::Relaxed) {
            return;
        }
        for hwnd in self.raw_window_handles.read().iter() {
            if let Some(window) = window_from_hwnd(hwnd.as_raw()) {
                if window.state.hovered.get() {
                    unsafe { SetCursor(None) };
                    break;
                }
            }
        }
    }

    fn is_cursor_visible(&self) -> bool {
        self.inner.cursor_visible.load(Ordering::Relaxed)
    }

    fn should_auto_hide_scrollbars(&self) -> bool {
        should_auto_hide_scrollbars()
    }

    fn read_from_clipboard(&self) -> Option<ClipboardItem> {
        read_from_clipboard()
    }

    fn write_to_clipboard(&self, item: ClipboardItem) {
        write_to_clipboard(item);
    }

    fn write_credentials(&self, url: &str, username: &str, password: &[u8]) -> Task<Result<()>> {
        let url = url.to_string();
        let username = username.to_string();
        let password = password.to_vec();
        self.foreground_executor
            .spawn(async move { write_credential(&url, &username, &password) })
    }

    fn read_credentials(&self, url: &str) -> Task<Result<Option<(String, Vec<u8>)>>> {
        let url = url.to_string();
        self.foreground_executor
            .spawn(async move { read_credential(&url) })
    }

    fn delete_credentials(&self, url: &str) -> Task<Result<()>> {
        let url = url.to_string();
        self.foreground_executor
            .spawn(async move { delete_credential(&url) })
    }

    fn keyboard_layout(&self) -> Box<dyn PlatformKeyboardLayout> {
        Box::new(
            LegacyKeyboardLayout::new()
                .log_err()
                .unwrap_or_else(LegacyKeyboardLayout::unknown),
        )
    }

    fn keyboard_mapper(&self) -> Rc<dyn PlatformKeyboardMapper> {
        Rc::new(LegacyKeyboardMapper::new())
    }

    fn on_keyboard_layout_change(&self, callback: Box<dyn FnMut()>) {
        self.inner
            .callbacks
            .keyboard_layout_change
            .set(Some(callback));
    }
}

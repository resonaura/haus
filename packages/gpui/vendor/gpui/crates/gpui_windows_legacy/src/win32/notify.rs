/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use gpui::{SharedString, SystemNotification, SystemNotificationResponse};
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows::Win32::UI::Shell::{
    NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_INFO, NIM_ADD, NIM_DELETE, NIM_MODIFY,
    NIN_BALLOONUSERCLICK, NOTIFYICONDATAW, Shell_NotifyIconW,
};
use windows::Win32::UI::WindowsAndMessaging::HICON;
use windows::core::{HRESULT, PCSTR, PCWSTR, w};

use super::dpi::is_vista_or_newer;
use super::util::{WM_GPUI_TRAY_NOTIFY, to_wide_null};

const TRAY_ICON_ID: u32 = 1;

/// Dynamically sets the Windows 7+ AppUserModelID when available; silent no-op on XP/Vista.
pub(crate) fn set_process_app_user_model_id(identifier: &str) {
    type SetAppIdFn = unsafe extern "system" fn(PCWSTR) -> HRESULT;
    unsafe {
        let Ok(shell32) = GetModuleHandleW(w!("shell32.dll")) else {
            return;
        };
        let Some(proc) = GetProcAddress(
            shell32,
            PCSTR(c"SetCurrentProcessExplicitAppUserModelID".as_ptr().cast()),
        ) else {
            return;
        };
        let func: SetAppIdFn = std::mem::transmute(proc);
        let wide = to_wide_null(identifier);
        let _ = func(PCWSTR(wide.as_ptr()));
    }
}

/// Windows 2000 / XP SP3+ notification presenter backed by classic `Shell_NotifyIconW` (`NIF_INFO`).
pub(crate) struct LegacyNotifier {
    icon_added: bool,
    active_tag: Option<SharedString>,
    app_name: String,
    response_callback: Option<Box<dyn FnMut(SystemNotificationResponse)>>,
}

impl LegacyNotifier {
    pub(crate) fn new() -> Self {
        Self {
            icon_added: false,
            active_tag: None,
            app_name: "Haus".to_string(),
            response_callback: None,
        }
    }

    pub(crate) fn set_app_name(&mut self, name: &str) {
        if !name.is_empty() {
            self.app_name = name.to_string();
        }
    }

    pub(crate) fn set_response_callback(
        &mut self,
        callback: Box<dyn FnMut(SystemNotificationResponse)>,
    ) {
        self.response_callback = Some(callback);
    }

    pub(crate) fn show(
        &mut self,
        hwnd: HWND,
        icon: HICON,
        notification: SystemNotification,
    ) {
        let mut nid = base_notify_data(hwnd, icon, &self.app_name);
        let flags = nid.uFlags;
        nid.uFlags = flags | NIF_INFO;
        nid.dwInfoFlags = NIIF_INFO;
        nid.szInfoTitle = encode_utf16_array::<64>(&notification.title);
        nid.szInfo = encode_utf16_array::<256>(&notification.body);

        let message = if self.icon_added { NIM_MODIFY } else { NIM_ADD };
        let ok = unsafe { Shell_NotifyIconW(message, &nid) }.as_bool();
        if ok {
            self.icon_added = true;
            self.active_tag = Some(notification.tag);
        }
    }

    pub(crate) fn dismiss(&mut self, hwnd: HWND, icon: HICON, tag: &str) {
        if self.active_tag.as_deref() != Some(tag) {
            return;
        }
        self.active_tag = None;
        if self.icon_added {
            let mut nid = base_notify_data(hwnd, icon, &self.app_name);
            let flags = nid.uFlags;
            nid.uFlags = flags | NIF_INFO;
            // Empty `szInfo` clears any currently visible balloon.
            unsafe {
                let _ = Shell_NotifyIconW(NIM_MODIFY, &nid);
            }
        }
    }

    pub(crate) fn handle_tray_message(&mut self, lparam: LPARAM) {
        let event = (lparam.0 as u32) & 0xFFFF;
        if event == NIN_BALLOONUSERCLICK {
            if let (Some(tag), Some(callback)) =
                (self.active_tag.clone(), self.response_callback.as_mut())
            {
                callback(SystemNotificationResponse {
                    tag,
                    action_id: None,
                });
            }
        }
    }

    pub(crate) fn cleanup(&mut self, hwnd: HWND) {
        if self.icon_added {
            let mut nid = NOTIFYICONDATAW::default();
            nid.cbSize = notify_icon_struct_size();
            nid.hWnd = hwnd;
            nid.uID = TRAY_ICON_ID;
            unsafe {
                let _ = Shell_NotifyIconW(NIM_DELETE, &nid);
            }
            self.icon_added = false;
            self.active_tag = None;
        }
    }
}

fn notify_icon_struct_size() -> u32 {
    if is_vista_or_newer() {
        std::mem::size_of::<NOTIFYICONDATAW>() as u32
    } else {
        // Windows XP SP2/SP3 rejects `cbSize` values containing the Vista+ `hBalloonIcon` field.
        std::mem::offset_of!(NOTIFYICONDATAW, hBalloonIcon) as u32
    }
}

fn base_notify_data(hwnd: HWND, icon: HICON, tip: &str) -> NOTIFYICONDATAW {
    let mut nid = NOTIFYICONDATAW::default();
    nid.cbSize = notify_icon_struct_size();
    nid.hWnd = hwnd;
    nid.uID = TRAY_ICON_ID;
    nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    nid.uCallbackMessage = WM_GPUI_TRAY_NOTIFY;
    nid.hIcon = icon;
    nid.szTip = encode_utf16_array::<128>(tip);
    nid
}

fn encode_utf16_array<const N: usize>(text: &str) -> [u16; N] {
    let mut dest = [0u16; N];
    if N == 0 {
        return dest;
    }
    let max_units = N - 1;
    for (slot, unit) in dest.iter_mut().take(max_units).zip(text.encode_utf16()) {
        *slot = unit;
    }
    dest
}

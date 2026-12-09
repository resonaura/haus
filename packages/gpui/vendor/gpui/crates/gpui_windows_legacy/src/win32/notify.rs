/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use gpui::{SharedString, SystemNotification, SystemNotificationResponse};
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::UI::Shell::{
    NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY, NIN_BALLOONUSERCLICK,
};
use windows::Win32::UI::WindowsAndMessaging::HICON;

#[cfg(feature = "target-win95")]
use windows::Win32::UI::Shell::{NOTIFYICONDATAA, Shell_NotifyIconA};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::Shell::{NIF_INFO, NIIF_INFO, NOTIFYICONDATAW, Shell_NotifyIconW};
#[cfg(not(feature = "target-win95"))]
use windows::core::{HRESULT, PCSTR, PCWSTR, w};

#[cfg(not(feature = "target-win95"))]
use super::dpi::{is_vista_or_newer, is_xp_or_newer};
#[cfg(feature = "target-win95")]
use super::util::utf8_to_acp_null;
#[cfg(not(feature = "target-win95"))]
use super::util::to_wide_null;
use super::util::WM_GPUI_TRAY_NOTIFY;

const TRAY_ICON_ID: u32 = 1;

/// Dynamically sets the Windows 7+ AppUserModelID when available; silent no-op on Win95/2000/XP/Vista.
pub(crate) fn set_process_app_user_model_id(identifier: &str) {
    #[cfg(feature = "target-win95")]
    {
        let _ = identifier;
    }
    #[cfg(not(feature = "target-win95"))]
    {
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
}

/// Tray notification presenter:
/// - Win95 RTM (`target-win95`): classic Shell32 v4.00 `Shell_NotifyIconA` V1 (`szTip`, 88 bytes).
/// - Win2000 / XP SP3+: `Shell_NotifyIconW` (`NIF_INFO` balloon).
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

    pub(crate) fn show(&mut self, hwnd: HWND, icon: HICON, notification: SystemNotification) {
        let message = if self.icon_added { NIM_MODIFY } else { NIM_ADD };
        #[cfg(feature = "target-win95")]
        let ok = {
            let tip = if notification.body.is_empty() {
                notification.title.to_string()
            } else {
                format!("{} - {}", notification.title, notification.body)
            };
            let nid = base_notify_data_a(hwnd, icon, &tip);
            unsafe { Shell_NotifyIconA(message, &nid) }.as_bool()
        };
        #[cfg(not(feature = "target-win95"))]
        let ok = {
            let mut nid = base_notify_data_w(hwnd, icon, &self.app_name);
            let flags = nid.uFlags;
            nid.uFlags = flags | NIF_INFO;
            nid.dwInfoFlags = NIIF_INFO;
            nid.szInfoTitle = encode_utf16_array::<64>(&notification.title);
            nid.szInfo = encode_utf16_array::<256>(&notification.body);
            unsafe { Shell_NotifyIconW(message, &nid) }.as_bool()
        };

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
            #[cfg(feature = "target-win95")]
            {
                let nid = base_notify_data_a(hwnd, icon, &self.app_name);
                unsafe {
                    let _ = Shell_NotifyIconA(NIM_MODIFY, &nid);
                }
            }
            #[cfg(not(feature = "target-win95"))]
            {
                let mut nid = base_notify_data_w(hwnd, icon, &self.app_name);
                let flags = nid.uFlags;
                nid.uFlags = flags | NIF_INFO;
                unsafe {
                    let _ = Shell_NotifyIconW(NIM_MODIFY, &nid);
                }
            }
        }
    }

    pub(crate) fn handle_tray_message(&mut self, lparam: LPARAM) {
        let event = (lparam.0 as u32) & 0xFFFF;
        // Win95 V1 tray icons trigger on left-click (`WM_LBUTTONUP = 0x0202`); NT 5.0+ uses balloon click.
        let clicked = event == NIN_BALLOONUSERCLICK
            || (cfg!(feature = "target-win95") && event == 0x0202);
        if clicked {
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
            #[cfg(feature = "target-win95")]
            {
                let mut nid = NOTIFYICONDATAA::default();
                nid.cbSize = win95_notify_icon_v1_size();
                nid.hWnd = hwnd;
                nid.uID = TRAY_ICON_ID;
                unsafe {
                    let _ = Shell_NotifyIconA(NIM_DELETE, &nid);
                }
            }
            #[cfg(not(feature = "target-win95"))]
            {
                let mut nid = NOTIFYICONDATAW::default();
                nid.cbSize = notify_icon_struct_size_w();
                nid.hWnd = hwnd;
                nid.uID = TRAY_ICON_ID;
                unsafe {
                    let _ = Shell_NotifyIconW(NIM_DELETE, &nid);
                }
            }
            self.icon_added = false;
            self.active_tag = None;
        }
    }
}

#[cfg(feature = "target-win95")]
const fn win95_notify_icon_v1_size() -> u32 {
    // Windows 95 Shell32 v4.00 `NOTIFYICONDATAA_V1_SIZE`: cbSize(4)+hWnd(4)+uID(4)+uFlags(4)
    // +uCallbackMessage(4)+hIcon(4)+szTip[64](64) = 88 bytes.
    88
}

#[cfg(feature = "target-win95")]
fn base_notify_data_a(hwnd: HWND, icon: HICON, tip: &str) -> NOTIFYICONDATAA {
    let mut nid = NOTIFYICONDATAA::default();
    nid.cbSize = win95_notify_icon_v1_size();
    nid.hWnd = hwnd;
    nid.uID = TRAY_ICON_ID;
    nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    nid.uCallbackMessage = WM_GPUI_TRAY_NOTIFY;
    nid.hIcon = icon;
    let ansi = utf8_to_acp_null(tip);
    let max_chars = 63; // V1 szTip is 64 bytes including NUL
    for (slot, &byte) in nid.szTip.iter_mut().take(max_chars).zip(ansi.iter()) {
        if byte == 0 {
            break;
        }
        *slot = byte as i8;
    }
    nid
}

#[cfg(not(feature = "target-win95"))]
fn notify_icon_struct_size_w() -> u32 {
    if is_vista_or_newer() {
        std::mem::size_of::<NOTIFYICONDATAW>() as u32
    } else if is_xp_or_newer() {
        std::mem::offset_of!(NOTIFYICONDATAW, hBalloonIcon) as u32
    } else {
        std::mem::offset_of!(NOTIFYICONDATAW, guidItem) as u32
    }
}

#[cfg(not(feature = "target-win95"))]
fn base_notify_data_w(hwnd: HWND, icon: HICON, tip: &str) -> NOTIFYICONDATAW {
    let mut nid = NOTIFYICONDATAW::default();
    nid.cbSize = notify_icon_struct_size_w();
    nid.hWnd = hwnd;
    nid.uID = TRAY_ICON_ID;
    nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    nid.uCallbackMessage = WM_GPUI_TRAY_NOTIFY;
    nid.hIcon = icon;
    nid.szTip = encode_utf16_array::<128>(tip);
    nid
}

#[cfg(not(feature = "target-win95"))]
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

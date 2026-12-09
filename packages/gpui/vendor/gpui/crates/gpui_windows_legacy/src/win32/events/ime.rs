/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use gpui::{KeyDownEvent, KeyUpEvent, Keystroke, ModifiersChangedEvent, PlatformInput};
use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
use windows::Win32::UI::Input::Ime::{
    ATTR_INPUT, CANDIDATEFORM, CFS_CANDIDATEPOS, CFS_POINT, COMPOSITIONFORM, CPS_COMPLETE,
    GCS_COMPATTR, GCS_COMPSTR, GCS_CURSORPOS, GCS_RESULTSTR, HIMC, IME_COMPOSITION_STRING,
    NI_COMPOSITIONSTR,
};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::Input::Ime::{
    IACE_DEFAULT, ImmAssociateContextEx, ImmGetCompositionStringW, ImmGetContext, ImmNotifyIME,
    ImmReleaseContext, ImmSetCandidateWindow, ImmSetCompositionWindow,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetFocus, VIRTUAL_KEY, VK_CAPITAL, VK_CONTROL, VK_LMENU, VK_LWIN, VK_MENU, VK_PACKET,
    VK_RMENU, VK_RWIN, VK_SHIFT,
};

#[cfg(feature = "target-win95")]
use std::ffi::c_void;
#[cfg(feature = "target-win95")]
use std::sync::OnceLock;
#[cfg(feature = "target-win95")]
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryA};
#[cfg(feature = "target-win95")]
use windows::core::{BOOL, PCSTR};

use super::super::keyboard::{
    current_capslock, current_modifiers, get_keystroke_key, parse_immutable, process_key,
};
use super::super::util::HiLoWord;
#[cfg(feature = "target-win95")]
use super::super::util::acp_to_utf8;
use super::super::window::{LegacyWindowInner, LegacyWindowState};

#[cfg(feature = "target-win95")]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn IsDBCSLeadByte(test_char: u8) -> i32;
}

/// Dynamic `imm32.dll` probe for `target-win95` so stock English Windows 95 RTM
/// (which does not ship `imm32.dll`) never imports `imm32.dll` statically, while
/// Win95 Far East / Win98 systems still get full IME composition via `ImmGetCompositionStringA`.
#[cfg(feature = "target-win95")]
struct DynamicImm32 {
    get_context: unsafe extern "system" fn(HWND) -> HIMC,
    release_context: unsafe extern "system" fn(HWND, HIMC) -> BOOL,
    get_comp_str_a: unsafe extern "system" fn(HIMC, u32, *mut c_void, u32) -> i32,
    notify_ime: unsafe extern "system" fn(HIMC, u32, u32, u32) -> BOOL,
    set_comp_win: unsafe extern "system" fn(HIMC, *const COMPOSITIONFORM) -> BOOL,
    set_cand_win: unsafe extern "system" fn(HIMC, *const CANDIDATEFORM) -> BOOL,
    associate_ctx: Option<unsafe extern "system" fn(HWND, HIMC) -> HIMC>,
}

#[cfg(feature = "target-win95")]
fn dynamic_imm32() -> Option<&'static DynamicImm32> {
    static API: OnceLock<Option<DynamicImm32>> = OnceLock::new();
    API.get_or_init(|| unsafe {
        let lib = LoadLibraryA(PCSTR(c"imm32.dll".as_ptr().cast())).ok()?;
        let get_context = GetProcAddress(lib, PCSTR(c"ImmGetContext".as_ptr().cast()))?;
        let release_context = GetProcAddress(lib, PCSTR(c"ImmReleaseContext".as_ptr().cast()))?;
        let get_comp_str_a =
            GetProcAddress(lib, PCSTR(c"ImmGetCompositionStringA".as_ptr().cast()))?;
        let notify_ime = GetProcAddress(lib, PCSTR(c"ImmNotifyIME".as_ptr().cast()))?;
        let set_comp_win = GetProcAddress(lib, PCSTR(c"ImmSetCompositionWindow".as_ptr().cast()))?;
        let set_cand_win = GetProcAddress(lib, PCSTR(c"ImmSetCandidateWindow".as_ptr().cast()))?;
        let associate_ctx =
            GetProcAddress(lib, PCSTR(c"ImmAssociateContext".as_ptr().cast()));
        Some(DynamicImm32 {
            get_context: std::mem::transmute(get_context),
            release_context: std::mem::transmute(release_context),
            get_comp_str_a: std::mem::transmute(get_comp_str_a),
            notify_ime: std::mem::transmute(notify_ime),
            set_comp_win: std::mem::transmute(set_comp_win),
            set_cand_win: std::mem::transmute(set_cand_win),
            associate_ctx: associate_ctx.map(|p| std::mem::transmute(p)),
        })
    })
    .as_ref()
}

impl LegacyWindowInner {
    pub(super) fn handle_keydown_msg(&self, wparam: WPARAM, lparam: LPARAM) -> Option<isize> {
        let input = build_key_event(wparam, lparam, &self.state, |keystroke, prefer| {
            PlatformInput::KeyDown(KeyDownEvent {
                keystroke,
                is_held: (lparam.0 & (1 << 30)) != 0,
                prefer_character_input: prefer,
            })
        })?;
        self.dispatch_input(input)
    }

    pub(super) fn handle_keyup_msg(&self, wparam: WPARAM, lparam: LPARAM) -> Option<isize> {
        let input = build_key_event(wparam, lparam, &self.state, |keystroke, _| {
            PlatformInput::KeyUp(KeyUpEvent { keystroke })
        })?;
        self.dispatch_input(input)
    }

    pub(super) fn handle_syskeyup_msg(&self, wparam: WPARAM, lparam: LPARAM) -> Option<isize> {
        let input = build_key_event(wparam, lparam, &self.state, |keystroke, _| {
            PlatformInput::KeyUp(KeyUpEvent { keystroke })
        })?;
        let _ = self.dispatch_input(input);
        Some(0)
    }

    pub(super) fn handle_char_msg(&self, wparam: WPARAM) -> Option<isize> {
        self.state.dead_key_pending.set(false);
        #[cfg(feature = "target-win95")]
        let text = {
            let byte = (wparam.0 & 0xFF) as u8;
            let bytes: [u8; 2];
            let slice = if let Some(lead) = self.state.pending_dbcs_lead.take() {
                bytes = [lead, byte];
                &bytes[..2]
            } else if unsafe { IsDBCSLeadByte(byte) } != 0 {
                self.state.pending_dbcs_lead.set(Some(byte));
                return Some(0);
            } else {
                bytes = [byte, 0];
                &bytes[..1]
            };
            let decoded = acp_to_utf8(slice);
            if decoded.is_empty() || decoded.chars().all(char::is_control) {
                return Some(0);
            }
            decoded
        };
        #[cfg(not(feature = "target-win95"))]
        let text = {
            let code_unit = wparam.0 as u16;
            match code_unit {
                0xD800..=0xDBFF => {
                    self.state.pending_surrogate.set(Some(code_unit));
                    return Some(0);
                }
                0xDC00..=0xDFFF => self
                    .state
                    .pending_surrogate
                    .take()
                    .and_then(|hi| String::from_utf16(&[hi, code_unit]).ok())?,
                _ => {
                    self.state.pending_surrogate.set(None);
                    char::from_u32(code_unit as u32)
                        .filter(|c| !c.is_control())
                        .map(|c| c.to_string())?
                }
            }
        };
        self.with_input_handler(|handler| {
            handler.replace_text_in_range(None, &text);
        });
        Some(0)
    }

    pub(super) fn handle_ime_position(&self, handle: HWND) -> Option<isize> {
        let caret = self.with_input_handler(|handler| {
            let range = handler.selected_text_range(false)?;
            let bounds = handler.bounds_for_range(range.range)?;
            let scale = self.state.scale_factor.get();
            Some(POINT {
                x: (bounds.origin.x.as_f32() * scale) as i32,
                y: (bounds.origin.y.as_f32() * scale) as i32
                    + ((bounds.size.height.as_f32() * scale) as i32 / 2),
            })
        })??;
        self.update_ime_caret(handle, caret);
        Some(0)
    }

    pub(crate) fn update_ime_caret(&self, handle: HWND, caret: POINT) {
        let Some(ctx) = ImeContext::get(handle) else {
            return;
        };
        let comp = COMPOSITIONFORM {
            dwStyle: CFS_POINT,
            ptCurrentPos: caret,
            ..Default::default()
        };
        let cand = CANDIDATEFORM {
            dwStyle: CFS_CANDIDATEPOS,
            ptCurrentPos: caret,
            ..Default::default()
        };
        #[cfg(feature = "target-win95")]
        if let Some(api) = dynamic_imm32() {
            unsafe {
                let _ = (api.set_comp_win)(ctx.himc, &comp);
                let _ = (api.set_cand_win)(ctx.himc, &cand);
            }
        }
        #[cfg(not(feature = "target-win95"))]
        unsafe {
            let _ = ImmSetCompositionWindow(ctx.himc, &comp);
            let _ = ImmSetCandidateWindow(ctx.himc, &cand);
        }
    }

    pub(super) fn update_ime_enabled(&self, handle: HWND) {
        let enabled = self
            .with_input_handler(|handler| handler.query_accepts_text_input())
            .unwrap_or(false);
        if enabled == self.state.ime_enabled.get() {
            return;
        }
        self.state.ime_enabled.set(enabled);
        #[cfg(feature = "target-win95")]
        if let Some(api) = dynamic_imm32() {
            unsafe {
                if !enabled {
                    if GetFocus() == handle {
                        if let Some(ctx) = ImeContext::get(handle) {
                            let _ =
                                (api.notify_ime)(ctx.himc, NI_COMPOSITIONSTR.0, CPS_COMPLETE.0, 0);
                        }
                    }
                    if let Some(assoc) = api.associate_ctx {
                        let _ = assoc(handle, HIMC::default());
                    }
                }
            }
        }
        #[cfg(not(feature = "target-win95"))]
        unsafe {
            if enabled {
                let _ = ImmAssociateContextEx(handle, HIMC::default(), IACE_DEFAULT);
            } else {
                if GetFocus() == handle {
                    if let Some(ctx) = ImeContext::get(handle) {
                        let _ = ImmNotifyIME(ctx.himc, NI_COMPOSITIONSTR, CPS_COMPLETE, 0);
                    }
                }
                let _ = ImmAssociateContextEx(handle, HIMC::default(), 0);
            }
        }
    }

    pub(super) fn handle_ime_composition(&self, handle: HWND, lparam: LPARAM) -> Option<isize> {
        let ctx = ImeContext::get(handle)?;
        let flags = lparam.0 as u32;
        if flags == 0 {
            self.with_input_handler(|h| h.replace_text_in_range(None, ""))?;
            return Some(0);
        }
        if (flags & GCS_RESULTSTR.0) != 0 {
            let text = read_ime_string(ctx.himc, GCS_RESULTSTR)?;
            self.with_input_handler(|h| {
                h.replace_text_in_range(None, &text);
            })?;
        }
        if (flags & GCS_COMPSTR.0) != 0 {
            let comp = read_ime_string(ctx.himc, GCS_COMPSTR)?;
            let char_len = comp.chars().count();
            let caret = (!comp.is_empty() && (flags & GCS_CURSORPOS.0) != 0).then(|| {
                let pos = query_ime_cursor_pos(ctx.himc);
                let clamped = if ime_cursor_adjacent_to_input(ctx.himc, pos) {
                    pos.min(char_len)
                } else {
                    char_len
                };
                clamped..clamped
            });
            self.with_input_handler(|h| {
                h.replace_and_mark_text_in_range(None, &comp, caret);
            })?;
        }
        ((flags & (GCS_RESULTSTR.0 | GCS_COMPSTR.0)) != 0).then_some(0)
    }
}

struct ImeContext {
    hwnd: HWND,
    himc: HIMC,
}

impl ImeContext {
    fn get(hwnd: HWND) -> Option<Self> {
        #[cfg(feature = "target-win95")]
        let himc = {
            let api = dynamic_imm32()?;
            unsafe { (api.get_context)(hwnd) }
        };
        #[cfg(not(feature = "target-win95"))]
        let himc = unsafe { ImmGetContext(hwnd) };
        (!himc.is_invalid()).then_some(Self { hwnd, himc })
    }
}

impl Drop for ImeContext {
    fn drop(&mut self) {
        #[cfg(feature = "target-win95")]
        if let Some(api) = dynamic_imm32() {
            unsafe {
                let _ = (api.release_context)(self.hwnd, self.himc);
            }
        }
        #[cfg(not(feature = "target-win95"))]
        unsafe {
            let _ = ImmReleaseContext(self.hwnd, self.himc);
        }
    }
}

fn query_ime_cursor_pos(ctx: HIMC) -> usize {
    #[cfg(feature = "target-win95")]
    {
        dynamic_imm32().map_or(0, |api| unsafe {
            (api.get_comp_str_a)(ctx, GCS_CURSORPOS.0, std::ptr::null_mut(), 0).max(0) as usize
        })
    }
    #[cfg(not(feature = "target-win95"))]
    unsafe {
        ImmGetCompositionStringW(ctx, GCS_CURSORPOS, None, 0).max(0) as usize
    }
}

fn read_ime_string(ctx: HIMC, kind: IME_COMPOSITION_STRING) -> Option<String> {
    #[cfg(feature = "target-win95")]
    {
        let api = dynamic_imm32()?;
        let byte_len = unsafe { (api.get_comp_str_a)(ctx, kind.0, std::ptr::null_mut(), 0) };
        if byte_len < 0 {
            return None;
        }
        let mut buf = vec![0u8; byte_len as usize + 1];
        unsafe {
            (api.get_comp_str_a)(ctx, kind.0, buf.as_mut_ptr().cast(), byte_len as u32);
        }
        Some(acp_to_utf8(&buf[..byte_len as usize]))
    }
    #[cfg(not(feature = "target-win95"))]
    {
        let byte_len = unsafe { ImmGetCompositionStringW(ctx, kind, None, 0) };
        if byte_len < 0 {
            return None;
        }
        let mut buf = vec![0u8; byte_len as usize + 2];
        unsafe {
            ImmGetCompositionStringW(ctx, kind, Some(buf.as_mut_ptr().cast()), byte_len as u32);
        }
        let words = unsafe {
            std::slice::from_raw_parts(buf.as_ptr().cast::<u16>(), (byte_len as usize) / 2)
        };
        Some(String::from_utf16_lossy(words))
    }
}

fn ime_cursor_adjacent_to_input(ctx: HIMC, cursor_pos: usize) -> bool {
    #[cfg(feature = "target-win95")]
    let (attrs, read) = {
        let Some(api) = dynamic_imm32() else {
            return false;
        };
        let size = unsafe { (api.get_comp_str_a)(ctx, GCS_COMPATTR.0, std::ptr::null_mut(), 0) };
        if size <= 0 {
            return false;
        }
        let mut buf = vec![0u8; size as usize];
        let r =
            unsafe { (api.get_comp_str_a)(ctx, GCS_COMPATTR.0, buf.as_mut_ptr().cast(), size as u32) };
        (buf, r)
    };
    #[cfg(not(feature = "target-win95"))]
    let (attrs, read) = {
        let size = unsafe { ImmGetCompositionStringW(ctx, GCS_COMPATTR, None, 0) };
        if size <= 0 {
            return false;
        }
        let mut buf = vec![0u8; size as usize];
        let r = unsafe {
            ImmGetCompositionStringW(ctx, GCS_COMPATTR, Some(buf.as_mut_ptr().cast()), size as u32)
        };
        (buf, r)
    };
    if read <= 0 {
        return false;
    }
    let at = cursor_pos < attrs.len() && attrs[cursor_pos] == ATTR_INPUT as u8;
    let before = cursor_pos > 0
        && cursor_pos - 1 < attrs.len()
        && attrs[cursor_pos - 1] == ATTR_INPUT as u8;
    at || before
}

fn build_key_event<F>(
    wparam: WPARAM,
    lparam: LPARAM,
    state: &LegacyWindowState,
    make: F,
) -> Option<PlatformInput>
where
    F: FnOnce(Keystroke, bool) -> PlatformInput,
{
    let vkey = VIRTUAL_KEY(wparam.loword());
    let mut modifiers = current_modifiers();
    match vkey {
        VK_SHIFT | VK_CONTROL | VK_MENU | VK_LMENU | VK_RMENU | VK_LWIN | VK_RWIN => {
            if state.last_reported_modifiers.get() == Some(modifiers) {
                return None;
            }
            state.last_reported_modifiers.set(Some(modifiers));
            Some(PlatformInput::ModifiersChanged(ModifiersChangedEvent {
                modifiers,
                capslock: current_capslock(),
            }))
        }
        VK_PACKET => None,
        VK_CAPITAL => {
            let capslock = current_capslock();
            if state.last_reported_capslock.get() == Some(capslock) {
                return None;
            }
            state.last_reported_capslock.set(Some(capslock));
            Some(PlatformInput::ModifiersChanged(ModifiersChangedEvent {
                modifiers,
                capslock,
            }))
        }
        vk => {
            let (key_char, prefer) = process_key(vk, lparam.hiword(), &state.dead_key_pending);
            let key = parse_immutable(vk).or_else(|| {
                let scan_code = (lparam.hiword() & 0xFF) as u32;
                get_keystroke_key(vk, scan_code, &mut modifiers)
            })?;
            Some(make(
                Keystroke {
                    modifiers,
                    key,
                    key_char,
                },
                prefer,
            ))
        }
    }
}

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
    GCS_COMPATTR, GCS_COMPSTR, GCS_CURSORPOS, GCS_RESULTSTR, HIMC, IACE_DEFAULT,
    IME_COMPOSITION_STRING, ImmAssociateContextEx, ImmGetCompositionStringW, ImmGetContext,
    ImmNotifyIME, ImmReleaseContext, ImmSetCandidateWindow, ImmSetCompositionWindow,
    NI_COMPOSITIONSTR,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetFocus, VIRTUAL_KEY, VK_CAPITAL, VK_CONTROL, VK_LMENU, VK_LWIN, VK_MENU, VK_PACKET,
    VK_RMENU, VK_RWIN, VK_SHIFT,
};

use super::super::keyboard::{
    current_capslock, current_modifiers, get_keystroke_key, parse_immutable, process_key,
};
use super::super::util::HiLoWord;
use super::super::window::{LegacyWindowInner, LegacyWindowState};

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
        let code_unit = wparam.0 as u16;
        let text = match code_unit {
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
        unsafe {
            let _ = ImmSetCompositionWindow(
                ctx.himc,
                &COMPOSITIONFORM {
                    dwStyle: CFS_POINT,
                    ptCurrentPos: caret,
                    ..Default::default()
                },
            );
            let _ = ImmSetCandidateWindow(
                ctx.himc,
                &CANDIDATEFORM {
                    dwStyle: CFS_CANDIDATEPOS,
                    ptCurrentPos: caret,
                    ..Default::default()
                },
            );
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
                h.replace_text_in_range(None, &String::from_utf16_lossy(&text));
            })?;
        }
        if (flags & GCS_COMPSTR.0) != 0 {
            let comp = read_ime_string(ctx.himc, GCS_COMPSTR)?;
            let caret = (!comp.is_empty() && (flags & GCS_CURSORPOS.0) != 0).then(|| {
                let pos =
                    unsafe { ImmGetCompositionStringW(ctx.himc, GCS_CURSORPOS, None, 0) } as usize;
                let clamped = if ime_cursor_adjacent_to_input(ctx.himc, pos) {
                    pos.min(comp.len())
                } else {
                    comp.len()
                };
                clamped..clamped
            });
            self.with_input_handler(|h| {
                h.replace_and_mark_text_in_range(
                    None,
                    &String::from_utf16_lossy(&comp),
                    caret,
                );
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
        let himc = unsafe { ImmGetContext(hwnd) };
        (!himc.is_invalid()).then_some(Self { hwnd, himc })
    }
}

impl Drop for ImeContext {
    fn drop(&mut self) {
        unsafe {
            let _ = ImmReleaseContext(self.hwnd, self.himc);
        }
    }
}

fn read_ime_string(ctx: HIMC, kind: IME_COMPOSITION_STRING) -> Option<Vec<u16>> {
    let byte_len = unsafe { ImmGetCompositionStringW(ctx, kind, None, 0) };
    if byte_len < 0 {
        return None;
    }
    let mut buf = vec![0u8; byte_len as usize + 2];
    unsafe {
        ImmGetCompositionStringW(ctx, kind, Some(buf.as_mut_ptr().cast()), byte_len as u32);
    }
    let words =
        unsafe { std::slice::from_raw_parts(buf.as_ptr().cast::<u16>(), (byte_len as usize) / 2) };
    Some(words.to_vec())
}

fn ime_cursor_adjacent_to_input(ctx: HIMC, cursor_pos: usize) -> bool {
    let size = unsafe { ImmGetCompositionStringW(ctx, GCS_COMPATTR, None, 0) };
    if size <= 0 {
        return false;
    }
    let mut attrs = vec![0u8; size as usize];
    let read = unsafe {
        ImmGetCompositionStringW(ctx, GCS_COMPATTR, Some(attrs.as_mut_ptr().cast()), size as u32)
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

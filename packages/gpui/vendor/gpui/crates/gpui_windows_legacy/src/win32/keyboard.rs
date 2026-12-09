/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use anyhow::Result;
use collections::HashMap;
use gpui::{
    Capslock, KeybindingKeystroke, Keystroke, Modifiers, PlatformKeyboardLayout,
    PlatformKeyboardMapper,
};
use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, GetKeyboardState, MAPVK_VK_TO_CHAR, MAPVK_VK_TO_VSC, VIRTUAL_KEY, VK_0, VK_1,
    VK_2, VK_3, VK_4, VK_5, VK_6, VK_7, VK_8, VK_9, VK_ABNT_C1, VK_APPS, VK_BACK, VK_BROWSER_BACK,
    VK_BROWSER_FORWARD, VK_CAPITAL, VK_CONTROL, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_F1,
    VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8, VK_F9, VK_F10, VK_F11, VK_F12, VK_F13, VK_F14,
    VK_F15, VK_F16, VK_F17, VK_F18, VK_F19, VK_F20, VK_F21, VK_F22, VK_F23, VK_F24, VK_HOME,
    VK_INSERT, VK_LCONTROL, VK_LEFT, VK_LMENU, VK_LWIN, VK_MENU, VK_NEXT, VK_OEM_1, VK_OEM_2,
    VK_OEM_3, VK_OEM_4, VK_OEM_5, VK_OEM_6, VK_OEM_7, VK_OEM_8, VK_OEM_102, VK_OEM_COMMA,
    VK_OEM_MINUS, VK_OEM_PERIOD, VK_OEM_PLUS, VK_PRIOR, VK_RCONTROL, VK_RETURN, VK_RIGHT, VK_RMENU,
    VK_RWIN, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
};
#[cfg(feature = "target-win95")]
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayoutNameA, MapVirtualKeyA, ToAscii};
#[cfg(not(feature = "target-win95"))]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyboardLayoutNameW, MapVirtualKeyW, ToUnicode,
};
use windows::Win32::UI::WindowsAndMessaging::KL_NAMELENGTH;

#[cfg(not(feature = "target-win95"))]
use super::dpi::is_win10_1607_or_newer;
#[cfg(feature = "target-win95")]
use super::util::acp_to_utf8;
use super::util::read_registry_string;

#[inline]
unsafe fn map_virtual_key(code: u32, map_type: windows::Win32::UI::Input::KeyboardAndMouse::MAP_VIRTUAL_KEY_TYPE) -> u32 {
    #[cfg(feature = "target-win95")]
    unsafe { MapVirtualKeyA(code, map_type) }
    #[cfg(not(feature = "target-win95"))]
    unsafe { MapVirtualKeyW(code, map_type) }
}

pub(crate) struct LegacyKeyboardLayout {
    id: String,
    name: String,
}

impl LegacyKeyboardLayout {
    pub(crate) fn new() -> Result<Self> {
        #[cfg(feature = "target-win95")]
        let id = {
            let mut buffer = [0u8; KL_NAMELENGTH as usize];
            unsafe { GetKeyboardLayoutNameA(&mut buffer)? };
            acp_to_utf8(&buffer)
        };
        #[cfg(not(feature = "target-win95"))]
        let id = {
            let mut buffer = [0u16; KL_NAMELENGTH as usize];
            unsafe { GetKeyboardLayoutNameW(&mut buffer)? };
            let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
            String::from_utf16_lossy(&buffer[..end])
        };
        let subkey = format!("System\\CurrentControlSet\\Control\\Keyboard Layouts\\{id}");
        let name = read_registry_string(HKEY_LOCAL_MACHINE, &subkey, "Layout Text")
            .unwrap_or_else(|| id.clone());
        Ok(Self { id, name })
    }

    pub(crate) fn unknown() -> Self {
        Self {
            id: "unknown".to_string(),
            name: "unknown".to_string(),
        }
    }
}

impl PlatformKeyboardLayout for LegacyKeyboardLayout {
    fn id(&self) -> &str {
        &self.id
    }

    fn name(&self) -> &str {
        &self.name
    }
}

pub(crate) struct LegacyKeyboardMapper {
    key_to_vkey: HashMap<String, (u16, bool)>,
    vkey_to_key: HashMap<u16, String>,
    vkey_to_shifted: HashMap<u16, String>,
}

impl LegacyKeyboardMapper {
    pub(crate) fn new() -> Self {
        let mut key_to_vkey = HashMap::default();
        let mut vkey_to_key = HashMap::default();
        let mut vkey_to_shifted = HashMap::default();
        for vkey in CANDIDATE_VKEYS {
            if let Some(key) = get_key_from_vkey(*vkey) {
                key_to_vkey.insert(key.clone(), (vkey.0, false));
                vkey_to_key.insert(vkey.0, key);
            }
            let scan_code = unsafe { map_virtual_key(vkey.0 as u32, MAPVK_VK_TO_VSC) };
            if scan_code == 0 {
                continue;
            }
            if let Some(shifted_key) = get_shifted_key(*vkey, scan_code) {
                key_to_vkey.insert(shifted_key.clone(), (vkey.0, true));
                vkey_to_shifted.insert(vkey.0, shifted_key);
            }
        }
        Self {
            key_to_vkey,
            vkey_to_key,
            vkey_to_shifted,
        }
    }

    fn get_vkey_from_key(&self, key: &str, use_key_equivalents: bool) -> Option<(u16, bool)> {
        if use_key_equivalents {
            get_vkey_from_key_with_us_layout(key)
        } else {
            self.key_to_vkey.get(key).cloned()
        }
    }
}

impl PlatformKeyboardMapper for LegacyKeyboardMapper {
    fn map_key_equivalent(
        &self,
        mut keystroke: Keystroke,
        use_key_equivalents: bool,
    ) -> KeybindingKeystroke {
        let Some((vkey, shifted_key)) = self.get_vkey_from_key(&keystroke.key, use_key_equivalents)
        else {
            return KeybindingKeystroke::from_keystroke(keystroke);
        };

        let shift = shifted_key || keystroke.modifiers.shift;
        keystroke.modifiers.shift = false;

        let Some(key) = self.vkey_to_key.get(&vkey).cloned() else {
            return KeybindingKeystroke::from_keystroke(keystroke);
        };

        keystroke.key = if shift {
            let Some(shifted_key) = self.vkey_to_shifted.get(&vkey).cloned() else {
                return KeybindingKeystroke::from_keystroke(keystroke);
            };
            shifted_key
        } else {
            key.clone()
        };

        let modifiers = Modifiers {
            shift,
            ..keystroke.modifiers
        };

        KeybindingKeystroke::new(keystroke, modifiers, key)
    }

    fn get_key_equivalents(&self) -> Option<&HashMap<char, char>> {
        None
    }
}

#[inline]
pub(crate) fn is_virtual_key_pressed(vkey: VIRTUAL_KEY) -> bool {
    unsafe { GetKeyState(vkey.0 as i32) < 0 }
}

#[inline]
pub(crate) fn current_modifiers() -> Modifiers {
    Modifiers {
        control: is_virtual_key_pressed(VK_CONTROL),
        alt: is_virtual_key_pressed(VK_MENU),
        shift: is_virtual_key_pressed(VK_SHIFT),
        platform: is_virtual_key_pressed(VK_LWIN) || is_virtual_key_pressed(VK_RWIN),
        function: false,
    }
}

#[inline]
pub(crate) fn current_capslock() -> Capslock {
    let on = unsafe { GetKeyState(VK_CAPITAL.0 as i32) & 1 } > 0;
    Capslock { on }
}

/// Returns true if `vkey` is a dead key on the current keyboard layout.
#[inline]
pub(crate) fn is_dead_vkey(vkey: VIRTUAL_KEY) -> bool {
    let mapped = unsafe { map_virtual_key(vkey.0 as u32, MAPVK_VK_TO_CHAR) };
    (mapped & 0x8000_0000) != 0
}

#[cfg(feature = "target-win95")]
unsafe fn to_unicode_probe(
    vkey: VIRTUAL_KEY,
    scan_code: u32,
    state: &[u8; 256],
    buffer: &mut [u16; 8],
    menu_active_flag: u32,
) -> i32 {
    let mut chars = 0u16;
    let ret = unsafe { ToAscii(vkey.0 as u32, scan_code, Some(state), &mut chars, menu_active_flag) };
    if ret == 0 {
        return 0;
    }
    let bytes = chars.to_le_bytes();
    let count = (ret.unsigned_abs() as usize).min(2);
    let text = acp_to_utf8(&bytes[..count]);
    let mut written = 0usize;
    for u in text.encode_utf16().take(buffer.len()) {
        buffer[written] = u;
        written += 1;
    }
    if ret < 0 {
        // Flush dead-key latch on Win95 using empty state.
        let mut flush = 0u16;
        let empty = [0u8; 256];
        let _ = unsafe { ToAscii(VK_SPACE.0 as u32, 0, Some(&empty), &mut flush, 0) };
        -(written as i32)
    } else {
        written as i32
    }
}

#[cfg(not(feature = "target-win95"))]
unsafe fn to_unicode_probe(
    vkey: VIRTUAL_KEY,
    scan_code: u32,
    state: &[u8; 256],
    buffer: &mut [u16; 8],
    menu_active_flag: u32,
) -> i32 {
    if is_win10_1607_or_newer() {
        return unsafe {
            ToUnicode(vkey.0 as u32, scan_code, Some(state), buffer, menu_active_flag | 0x4)
        };
    }
    let len = unsafe { ToUnicode(vkey.0 as u32, scan_code, Some(state), buffer, menu_active_flag) };
    if len < 0 {
        let mut flush_buf = [0u16; 8];
        let empty_state = [0u8; 256];
        let _ = unsafe { ToUnicode(VK_SPACE.0 as u32, 0, Some(&empty_state), &mut flush_buf, 0) };
    }
    len
}

pub(crate) fn process_key(
    vkey: VIRTUAL_KEY,
    scan_code: u16,
    dead_key_pending: &std::cell::Cell<bool>,
) -> (Option<String>, bool) {
    #[cfg(feature = "target-win95")]
    let pre_win10 = true;
    #[cfg(not(feature = "target-win95"))]
    let pre_win10 = !is_win10_1607_or_newer();

    if pre_win10 {
        if is_dead_vkey(vkey) {
            dead_key_pending.set(true);
            let mapped = unsafe { map_virtual_key(vkey.0 as u32, MAPVK_VK_TO_CHAR) };
            let ch = char::from_u32(mapped & 0xFFFF).map(|c| c.to_string());
            return (ch, true);
        }
        if dead_key_pending.get() {
            dead_key_pending.set(false);
            return (None, true);
        }
    }

    let mut keyboard_state = [0u8; 256];
    unsafe {
        if GetKeyboardState(&mut keyboard_state).is_err() {
            return (None, false);
        }
    }

    let mut buffer_c = [0u16; 8];
    let result_c = unsafe {
        to_unicode_probe(vkey, scan_code as u32, &keyboard_state, &mut buffer_c, 0)
    };

    if result_c == 0 {
        return (None, false);
    }

    let c = &buffer_c[..result_c.unsigned_abs() as usize];
    let key_char = String::from_utf16(c)
        .ok()
        .filter(|s| !s.is_empty() && !s.chars().next().unwrap().is_control());

    if result_c < 0 {
        return (key_char, true);
    }
    if key_char.is_none() {
        return (None, false);
    }

    let keyboard_state = std::hint::black_box(keyboard_state);
    let ctrl_down = (keyboard_state[VK_CONTROL.0 as usize] & 0x80) != 0;
    let alt_down = (keyboard_state[VK_MENU.0 as usize] & 0x80) != 0;
    let win_down = (keyboard_state[VK_LWIN.0 as usize] & 0x80) != 0
        || (keyboard_state[VK_RWIN.0 as usize] & 0x80) != 0;

    if !(ctrl_down || alt_down || win_down) {
        return (key_char, false);
    }

    let mut state_no_modifiers = keyboard_state;
    for vk in [
        VK_CONTROL,
        VK_LCONTROL,
        VK_RCONTROL,
        VK_MENU,
        VK_LMENU,
        VK_RMENU,
        VK_LWIN,
        VK_RWIN,
    ] {
        state_no_modifiers[vk.0 as usize] = 0;
    }

    let mut buffer_no_mod = [0u16; 8];
    let result_no_mod = unsafe {
        to_unicode_probe(
            vkey,
            scan_code as u32,
            &state_no_modifiers,
            &mut buffer_no_mod,
            0,
        )
    };
    let c_no_mod = &buffer_no_mod[..result_no_mod.unsigned_abs() as usize];
    (key_char, result_c != result_no_mod || c != c_no_mod)
}

pub(crate) fn parse_immutable(vkey: VIRTUAL_KEY) -> Option<String> {
    Some(
        match vkey {
            VK_SPACE => "space",
            VK_BACK => "backspace",
            VK_RETURN => "enter",
            VK_TAB => "tab",
            VK_UP => "up",
            VK_DOWN => "down",
            VK_RIGHT => "right",
            VK_LEFT => "left",
            VK_HOME => "home",
            VK_END => "end",
            VK_PRIOR => "pageup",
            VK_NEXT => "pagedown",
            VK_BROWSER_BACK => "back",
            VK_BROWSER_FORWARD => "forward",
            VK_ESCAPE => "escape",
            VK_INSERT => "insert",
            VK_DELETE => "delete",
            VK_APPS => "menu",
            VK_F1 => "f1",
            VK_F2 => "f2",
            VK_F3 => "f3",
            VK_F4 => "f4",
            VK_F5 => "f5",
            VK_F6 => "f6",
            VK_F7 => "f7",
            VK_F8 => "f8",
            VK_F9 => "f9",
            VK_F10 => "f10",
            VK_F11 => "f11",
            VK_F12 => "f12",
            VK_F13 => "f13",
            VK_F14 => "f14",
            VK_F15 => "f15",
            VK_F16 => "f16",
            VK_F17 => "f17",
            VK_F18 => "f18",
            VK_F19 => "f19",
            VK_F20 => "f20",
            VK_F21 => "f21",
            VK_F22 => "f22",
            VK_F23 => "f23",
            VK_F24 => "f24",
            _ => return None,
        }
        .to_string(),
    )
}

pub(crate) fn get_keystroke_key(
    vkey: VIRTUAL_KEY,
    scan_code: u32,
    modifiers: &mut Modifiers,
) -> Option<String> {
    if modifiers.shift && need_to_convert_to_shifted_key(vkey) {
        get_shifted_key(vkey, scan_code).inspect(|_| {
            modifiers.shift = false;
        })
    } else {
        get_key_from_vkey(vkey)
    }
}

fn get_key_from_vkey(vkey: VIRTUAL_KEY) -> Option<String> {
    let key_data = unsafe { map_virtual_key(vkey.0 as u32, MAPVK_VK_TO_CHAR) };
    if key_data == 0 {
        return None;
    }
    let key = char::from_u32(key_data & 0xFFFF)?;
    Some(key.to_ascii_lowercase().to_string())
}

#[inline]
fn need_to_convert_to_shifted_key(vkey: VIRTUAL_KEY) -> bool {
    matches!(
        vkey,
        VK_OEM_3
            | VK_OEM_MINUS
            | VK_OEM_PLUS
            | VK_OEM_4
            | VK_OEM_5
            | VK_OEM_6
            | VK_OEM_1
            | VK_OEM_7
            | VK_OEM_COMMA
            | VK_OEM_PERIOD
            | VK_OEM_2
            | VK_OEM_102
            | VK_OEM_8
            | VK_ABNT_C1
            | VK_0
            | VK_1
            | VK_2
            | VK_3
            | VK_4
            | VK_5
            | VK_6
            | VK_7
            | VK_8
            | VK_9
    )
}

fn get_shifted_key(vkey: VIRTUAL_KEY, scan_code: u32) -> Option<String> {
    let mut state = [0u8; 256];
    state[VK_SHIFT.0 as usize] = 0x80;
    let mut buffer = [0u16; 8];
    let len = unsafe { to_unicode_probe(vkey, scan_code, &state, &mut buffer, 0x1) };
    match len {
        len if len > 0 => String::from_utf16(&buffer[..len as usize])
            .ok()
            .filter(|c| !c.is_empty() && !c.chars().next().unwrap().is_control()),
        len if len < 0 => String::from_utf16(&buffer[..(-len as usize)]).ok(),
        _ => None,
    }
}

fn get_vkey_from_key_with_us_layout(key: &str) -> Option<(u16, bool)> {
    const US_MAP: &[(&str, VIRTUAL_KEY, bool)] = &[
        ("`", VK_OEM_3, false), ("~", VK_OEM_3, true),
        ("1", VK_1, false), ("!", VK_1, true), ("2", VK_2, false), ("@", VK_2, true),
        ("3", VK_3, false), ("#", VK_3, true), ("4", VK_4, false), ("$", VK_4, true),
        ("5", VK_5, false), ("%", VK_5, true), ("6", VK_6, false), ("^", VK_6, true),
        ("7", VK_7, false), ("&", VK_7, true), ("8", VK_8, false), ("*", VK_8, true),
        ("9", VK_9, false), ("(", VK_9, true), ("0", VK_0, false), (")", VK_0, true),
        ("-", VK_OEM_MINUS, false), ("_", VK_OEM_MINUS, true),
        ("=", VK_OEM_PLUS, false), ("+", VK_OEM_PLUS, true),
        ("[", VK_OEM_4, false), ("{", VK_OEM_4, true),
        ("]", VK_OEM_6, false), ("}", VK_OEM_6, true),
        ("\\", VK_OEM_5, false), ("|", VK_OEM_5, true),
        (";", VK_OEM_1, false), (":", VK_OEM_1, true),
        ("'", VK_OEM_7, false), ("\"", VK_OEM_7, true),
        (",", VK_OEM_COMMA, false), ("<", VK_OEM_COMMA, true),
        (".", VK_OEM_PERIOD, false), (">", VK_OEM_PERIOD, true),
        ("/", VK_OEM_2, false), ("?", VK_OEM_2, true),
    ];
    US_MAP.iter().find(|(k, _, _)| *k == key).map(|(_, vk, sh)| (vk.0, *sh))
}

const CANDIDATE_VKEYS: &[VIRTUAL_KEY] = &[
    VK_OEM_3, VK_OEM_MINUS, VK_OEM_PLUS, VK_OEM_4, VK_OEM_5, VK_OEM_6, VK_OEM_1, VK_OEM_7,
    VK_OEM_COMMA, VK_OEM_PERIOD, VK_OEM_2, VK_OEM_102, VK_OEM_8, VK_ABNT_C1, VK_0, VK_1, VK_2,
    VK_3, VK_4, VK_5, VK_6, VK_7, VK_8, VK_9,
];

//! Automation queries, simulated input, and clock controls for [`EmbeddedGpuixRenderer`].

use std::collections::HashMap;
#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use std::sync::mpsc::sync_channel;

use crate::element_tree::HighlightMatch;
#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use crate::renderer::{recv_ui_response_raw, ClockControl, KeyInput, MouseInput, UiCommand};
#[cfg(target_os = "macos")]
use crate::renderer::{update_window_raw, update_window_without_view_raw};
use crate::renderer::{collect_text, raw_element_id, ElementBounds};

use super::EmbeddedGpuixRenderer;

impl EmbeddedGpuixRenderer {
    fn automation_bounds(&self) -> Result<HashMap<u64, crate::automation::ElementBounds>, String> {
        if self.headless.is_some() {
            return Ok(HashMap::new());
        }
        #[cfg(target_os = "macos")]
        return Ok(crate::automation::all_bounds());
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return Ok(self.painted_frame.all_bounds());
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_automation_tree(&self, force_render: Option<bool>) -> Result<String, String> {
        if force_render == Some(true) {
            self.render_now()?;
        }
        let bounds = self.automation_bounds()?;
        let tree = self.tree.lock().unwrap();
        let json = tree.to_automation_json(&bounds);
        serde_json::to_string(&json).map_err(|e| format!("JSON serialization failed: {e}"))
    }

    pub fn get_element_bounds(
        &self,
        id: f64,
        force_render: Option<bool>,
    ) -> Result<Option<ElementBounds>, String> {
        let id = raw_element_id(id)?;
        if force_render == Some(true) {
            self.render_now()?;
        }
        if self.headless.is_some() {
            return Ok(None);
        }
        #[cfg(target_os = "macos")]
        return Ok(crate::automation::get_bounds(id).map(ElementBounds::from_painted));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return Ok(self.painted_frame.bounds(id).map(ElementBounds::from_painted));
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_elements_at(
        &self,
        x: f64,
        y: f64,
        force_render: Option<bool>,
    ) -> Result<Vec<f64>, String> {
        if force_render == Some(true) {
            self.render_now()?;
        }
        let bounds = self.automation_bounds()?;
        let tree = self.tree.lock().unwrap();
        Ok(tree
            .elements_at(x, y, &|id| bounds.get(&id).copied())
            .into_iter()
            .map(|id| id as f64)
            .collect())
    }

    pub fn get_all_text(&self) -> Vec<String> {
        let tree = self.tree.lock().unwrap();
        let mut texts = Vec::new();
        if let Some(root_id) = tree.root_id {
            collect_text(root_id, &tree, &mut texts);
        }
        texts
    }

    pub fn get_painted_text(&self) -> Vec<String> {
        crate::text::painted_text()
    }

    pub fn get_painted_highlights(&self) -> Vec<HighlightMatch> {
        crate::text::painted_highlights()
            .into_iter()
            .map(Into::into)
            .collect()
    }

    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
    fn dispatch_mouse(&self, input: MouseInput) -> Result<(), String> {
        let (response, receiver) = sync_channel(1);
        self.send_ui_command(UiCommand::DispatchMouse { input, response })?;
        recv_ui_response_raw(receiver, "the GPUI UI command")?
    }

    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
    fn dispatch_key(&self, input: KeyInput) -> Result<(), String> {
        let (response, receiver) = sync_channel(1);
        self.send_ui_command(UiCommand::DispatchKey { input, response })?;
        recv_ui_response_raw(receiver, "the GPUI key command")?
    }

    pub fn simulate_keystrokes(&self, keystrokes: String) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_without_view_raw(move |w, cx| {
            crate::automation::dispatch_keystrokes(w, cx, &keystrokes)
        })?;
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.dispatch_key(KeyInput::Keystrokes(keystrokes));
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn simulate_key_down(&self, keystroke: String, is_held: Option<bool>) -> Result<(), String> {
        let is_held = is_held.unwrap_or(false);
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_without_view_raw(move |w, cx| {
            crate::automation::dispatch_key_down(w, cx, &keystroke, is_held)
        })?;
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.dispatch_key(KeyInput::Down { keystroke, is_held });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn simulate_key_up(&self, keystroke: String) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_without_view_raw(move |w, cx| {
            crate::automation::dispatch_key_up(w, cx, &keystroke)
        })?;
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.dispatch_key(KeyInput::Up(keystroke));
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn simulate_click(
        &self,
        x: f64,
        y: f64,
        button: Option<u32>,
        modifiers: Option<String>,
    ) -> Result<(), String> {
        let button = button.unwrap_or(0);
        let modifiers = crate::automation::parse_modifiers(modifiers.as_deref());
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_without_view_raw(move |w, cx| {
            crate::automation::dispatch_click(w, cx, x, y, button, modifiers);
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.dispatch_mouse(MouseInput::Click { x, y, button, modifiers });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn simulate_mouse_down(
        &self,
        x: f64,
        y: f64,
        button: Option<u32>,
        modifiers: Option<String>,
    ) -> Result<(), String> {
        let button = button.unwrap_or(0);
        let modifiers = crate::automation::parse_modifiers(modifiers.as_deref());
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_without_view_raw(move |w, cx| {
            crate::automation::dispatch_mouse_down(w, cx, x, y, button, modifiers);
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.dispatch_mouse(MouseInput::Down { x, y, button, modifiers });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn simulate_mouse_up(
        &self,
        x: f64,
        y: f64,
        button: Option<u32>,
        modifiers: Option<String>,
    ) -> Result<(), String> {
        let button = button.unwrap_or(0);
        let modifiers = crate::automation::parse_modifiers(modifiers.as_deref());
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_without_view_raw(move |w, cx| {
            crate::automation::dispatch_mouse_up(w, cx, x, y, button, modifiers);
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.dispatch_mouse(MouseInput::Up { x, y, button, modifiers });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn simulate_mouse_move(
        &self,
        x: f64,
        y: f64,
        pressed_button: Option<u32>,
        modifiers: Option<String>,
    ) -> Result<(), String> {
        let modifiers = crate::automation::parse_modifiers(modifiers.as_deref());
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_without_view_raw(move |w, cx| {
            crate::automation::dispatch_mouse_move(w, cx, x, y, pressed_button, modifiers);
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.dispatch_mouse(MouseInput::Move { x, y, pressed_button, modifiers });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn simulate_scroll_wheel(
        &self,
        x: f64,
        y: f64,
        delta_x: f64,
        delta_y: f64,
        modifiers: Option<String>,
        touch_phase: Option<String>,
    ) -> Result<(), String> {
        let modifiers = crate::automation::parse_modifiers(modifiers.as_deref());
        let phase = crate::automation::parse_touch_phase(touch_phase.as_deref());
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_without_view_raw(move |w, cx| {
            crate::automation::dispatch_scroll_wheel_with_phase(
                w, cx, x, y, delta_x, delta_y, modifiers, phase,
            );
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.dispatch_mouse(MouseInput::Wheel {
            x,
            y,
            delta_x,
            delta_y,
            modifiers,
            touch_phase: phase,
        });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn clock_pause(&self) -> Result<f64, String> {
        if self.headless.is_some() {
            return Ok(0.0);
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|v, _w, cx| {
            let now = v.clock.pause();
            cx.notify();
            now
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::ControlClock {
                control: ClockControl::Pause,
                response,
            })?;
            return recv_ui_response_raw(receiver, "the automation clock command");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn clock_set(&self, now_ms: f64) -> Result<f64, String> {
        if self.headless.is_some() {
            return Ok(now_ms);
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |v, _w, cx| {
            let now = v.clock.set_ms(now_ms);
            cx.notify();
            now
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::ControlClock {
                control: ClockControl::Set(now_ms),
                response,
            })?;
            return recv_ui_response_raw(receiver, "the automation clock command");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn clock_fast_forward(&self, delta_ms: f64) -> Result<f64, String> {
        if self.headless.is_some() {
            return Ok(delta_ms);
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |v, _w, cx| {
            let now = v.clock.fast_forward_ms(delta_ms);
            cx.notify();
            now
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::ControlClock {
                control: ClockControl::FastForward(delta_ms),
                response,
            })?;
            return recv_ui_response_raw(receiver, "the automation clock command");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn clock_resume(&self) -> Result<f64, String> {
        if self.headless.is_some() {
            return Ok(0.0);
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|v, _w, cx| {
            let now = v.clock.resume();
            cx.notify();
            now
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::ControlClock {
                control: ClockControl::Resume,
                response,
            })?;
            return recv_ui_response_raw(receiver, "the automation clock command");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }
}

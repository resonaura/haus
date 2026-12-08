//! Focus, selection, scroll, motion, debug overlay, and performance metrics
//! methods for [`EmbeddedGpuixRenderer`].

#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use std::sync::mpsc::sync_channel;

#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use crate::renderer::{recv_ui_response_raw, UiCommand};
#[cfg(target_os = "macos")]
use crate::renderer::{
    invalidate_window_raw, queue_virtual_list_scroll, update_window_raw, SCROLL_HANDLES,
    VIRTUAL_LIST_STATES,
};
use crate::renderer::raw_element_id;
use crate::scroll_state::NativeScrollState;

use super::EmbeddedGpuixRenderer;

impl EmbeddedGpuixRenderer {
    pub fn focus_element(&self, element_id: f64) -> Result<(), String> {
        let id = raw_element_id(element_id)?;
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            view.request_focus(id, window, cx);
            window.refresh();
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::FocusElement(id));
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn focus_next(&self) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, cx| w.focus_next(cx));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::FocusNext);
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn focus_previous(&self) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, cx| w.focus_prev(cx));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::FocusPrevious);
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_focused_element_id(&self) -> Result<Option<f64>, String> {
        if self.headless.is_some() {
            return Ok(None);
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|view, window, _cx| {
            view.focused_element_id(window).map(|id| id as f64)
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::GetFocusedElementId { response })?;
            return recv_ui_response_raw(receiver, "the focused element id query")
                .map(|id| id.map(|id| id as f64));
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn focus_next_within(&self, element_id: f64) -> Result<(), String> {
        let id = raw_element_id(element_id)?;
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            view.focus_next_within(id, window, cx);
            cx.notify();
            window.refresh();
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::FocusNextWithin(id));
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn focus_previous_within(&self, element_id: f64) -> Result<(), String> {
        let id = raw_element_id(element_id)?;
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            view.focus_previous_within(id, window, cx);
            cx.notify();
            window.refresh();
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::FocusPreviousWithin(id));
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn set_window_key_events(
        &self,
        key_down: bool,
        key_up: bool,
        event_id: f64,
    ) -> Result<(), String> {
        let event_id = raw_element_id(event_id)?;
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            view.window_key_down = key_down;
            view.window_key_up = key_up;
            view.window_key_event_id = event_id;
            cx.notify();
            window.refresh();
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::SetWindowKeyEvents {
            key_down,
            key_up,
            event_id,
        });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn blur(&self) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, _cx| w.blur());
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::Blur);
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn set_window_selection_change(&self, enabled: bool, event_id: f64) -> Result<(), String> {
        let event_id = raw_element_id(event_id)?;
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            view.set_selection_change_listener(enabled, event_id);
            cx.notify();
            window.refresh();
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::SetWindowSelectionChange { enabled, event_id });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_selected_text(&self) -> Option<String> {
        self.selection.lock().selected_text()
    }

    pub fn clear_selection(&self) -> Result<(), String> {
        self.selection.lock().clear();
        self.request_invalidate()
    }

    pub fn scroll_to(&self, element_id: f64, x: f64, y: f64) -> Result<(), String> {
        let id = raw_element_id(element_id)?;
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        {
            if !VIRTUAL_LIST_STATES.with(|cell| {
                let states = cell.borrow();
                let Some(state) = states.get(&id) else {
                    return false;
                };
                state.set_offset_from_scrollbar(gpui::point(gpui::px(x as f32), gpui::px(y as f32)));
                true
            }) {
                SCROLL_HANDLES.with(|cell| {
                    if let Some(handle) = cell.borrow().get(&id) {
                        handle.set_offset(gpui::point(gpui::px(x as f32), gpui::px(y as f32)));
                    }
                });
            }
            return invalidate_window_raw();
        }
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::ScrollTo {
            id,
            x: x as f32,
            y: y as f32,
        });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn scroll_to_item(
        &self,
        element_id: f64,
        index: f64,
        offset_in_item: Option<f64>,
    ) -> Result<(), String> {
        let id = raw_element_id(element_id)?;
        let index = index as usize;
        let offset = offset_in_item.unwrap_or(0.0) as f32;
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        {
            if !VIRTUAL_LIST_STATES.with(|cell| {
                if !cell.borrow().contains_key(&id) {
                    return false;
                }
                queue_virtual_list_scroll(id, index, offset);
                true
            }) {
                SCROLL_HANDLES.with(|cell| {
                    if let Some(handle) = cell.borrow().get(&id) {
                        handle.scroll_to_item(index);
                    }
                });
            }
            return invalidate_window_raw();
        }
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::ScrollToItem { id, index, offset });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn scroll_into_view(&self, element_id: f64) -> Result<(), String> {
        let id = raw_element_id(element_id)?;
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            if view.scroll_element_into_view(id) {
                cx.notify();
                window.refresh();
            }
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::ScrollIntoView { id });
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_list_scroll_top(&self, element_id: f64) -> Result<Option<Vec<f64>>, String> {
        let id = raw_element_id(element_id)?;
        if self.headless.is_some() {
            return Ok(None);
        }
        #[cfg(target_os = "macos")]
        return Ok(VIRTUAL_LIST_STATES.with(|cell| {
            cell.borrow().get(&id).map(|state| {
                let top = state.logical_scroll_top();
                vec![
                    top.item_ix as f64,
                    f64::from(f32::from(top.offset_in_item)),
                    f64::from(f32::from(state.viewport_bounds().size.height)),
                ]
            })
        }));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::GetListScrollTop { id, response })?;
            return Ok(recv_ui_response_raw(receiver, "the GPUI list scroll query")?.map(|t| t.to_vec()));
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_scroll_offset(&self, element_id: f64) -> Result<Option<Vec<f64>>, String> {
        let id = raw_element_id(element_id)?;
        if self.headless.is_some() {
            return Ok(None);
        }
        #[cfg(target_os = "macos")]
        return Ok(VIRTUAL_LIST_STATES
            .with(|cell| {
                cell.borrow().get(&id).map(|state| {
                    let o = state.scroll_px_offset_for_scrollbar();
                    vec![f64::from(f32::from(o.x)), f64::from(f32::from(o.y))]
                })
            })
            .or_else(|| {
                SCROLL_HANDLES.with(|cell| {
                    cell.borrow().get(&id).map(|h| {
                        let o = h.offset();
                        vec![f64::from(f32::from(o.x)), f64::from(f32::from(o.y))]
                    })
                })
            }));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::GetScrollOffset { id, response })?;
            return Ok(recv_ui_response_raw(receiver, "the GPUI scroll query")?.map(|[x, y]| vec![x, y]));
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_scroll_state(&self, scroll_id: String) -> Result<Option<NativeScrollState>, String> {
        if self.headless.is_some() {
            return Ok(None);
        }
        #[cfg(target_os = "macos")]
        return Ok(crate::scroll_state::get_scroll_state_by_id(&scroll_id));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::GetScrollState { scroll_id, response })?;
            return recv_ui_response_raw(receiver, "the native scroll state query");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn scroll_to_id(&self, scroll_id: String, x: f64, y: f64) -> Result<bool, String> {
        if self.headless.is_some() {
            return Ok(false);
        }
        #[cfg(target_os = "macos")]
        {
            let moved = crate::scroll_state::scroll_to_by_id(&scroll_id, x, y);
            if moved {
                invalidate_window_raw()?;
            }
            return Ok(moved);
        }
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::ScrollToId { scroll_id, x, y, response })?;
            return recv_ui_response_raw(receiver, "the native scroll_to_id command");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn set_motion_value(&self, id: String, value: f64) -> Result<(), String> {
        if self.headless.is_some() {
            crate::motion_values::set_motion_value(&id, value, web_time::Instant::now());
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            let now = view.clock.now();
            if crate::motion_values::set_motion_value(&id, value, now) {
                cx.notify();
                if window.drawn_frames() == 0 {
                    window.refresh();
                }
            }
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::SetMotionValue { id, value, response })?;
            return recv_ui_response_raw(receiver, "set_motion_value");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_motion_value(&self, id: String) -> Result<Option<f64>, String> {
        if self.headless.is_some() {
            return Ok(crate::motion_values::get_motion_value(&id));
        }
        #[cfg(target_os = "macos")]
        return Ok(crate::motion_values::get_motion_value(&id));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::GetMotionValue { id, response })?;
            return recv_ui_response_raw(receiver, "get_motion_value");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn animate_motion_value(&self, id: String, spec_json: String) -> Result<(), String> {
        if self.headless.is_some() {
            return crate::motion_values::animate_motion_value(
                &id,
                &spec_json,
                web_time::Instant::now(),
            );
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            let now = view.clock.now();
            let res = crate::motion_values::animate_motion_value(&id, &spec_json, now);
            if res.is_ok() {
                cx.notify();
                if window.drawn_frames() == 0 {
                    window.refresh();
                }
            }
            res
        })?;
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::AnimateMotionValue { id, spec_json, response })?;
            return recv_ui_response_raw(receiver, "animate_motion_value")?;
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn configure_motion_value(&self, id: String, config_json: String) -> Result<(), String> {
        if self.headless.is_some() {
            return crate::motion_values::configure_motion_value(
                &id,
                &config_json,
                web_time::Instant::now(),
            )
            .map(|_| ());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            let now = view.clock.now();
            let res = crate::motion_values::configure_motion_value(&id, &config_json, now);
            if matches!(res, Ok(true)) {
                cx.notify();
                if window.drawn_frames() == 0 {
                    window.refresh();
                }
            }
            res.map(|_| ())
        })?;
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::ConfigureMotionValue {
                id,
                config_json,
                response,
            })?;
            return recv_ui_response_raw(receiver, "configure_motion_value")?;
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }
}

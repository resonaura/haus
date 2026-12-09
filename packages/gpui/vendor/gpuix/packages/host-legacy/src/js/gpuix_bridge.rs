/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! In-process Rust bridge backing the virtual `@gpuix/native` module inside
//! QuickJS-NG, delegating directly to `gpuix_native::EmbeddedGpuixRenderer`.

use std::collections::HashMap;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};

use gpuix_native::{
    is_terminal_embedded, EmbeddedGpuixRenderer, EventPayload, NotificationOptions,
    NotificationResponse, PathPromptOptions, WindowOptions,
};
use rquickjs::{Ctx, Function, Object, Result as JsResult, TypedArray};
use serde_json::{json, Value as JsonValue};

use crate::app::EMBEDDED_FONTS;

/// Cross-thread messages pumped back into the QuickJS-NG event loop.
#[derive(Debug)]
pub enum HostEvent {
    GpuixEvent {
        renderer_id: u32,
        payload_json: String,
    },
    NotificationResponse {
        renderer_id: u32,
        response_json: String,
    },
    PathPromptResult {
        request_id: u32,
        result: Result<Option<Vec<String>>, String>,
    },
}

/// Manages active `EmbeddedGpuixRenderer` instances owned by the JS host.
pub struct GpuixBridgeState {
    next_id: u32,
    headless: bool,
    renderers: HashMap<u32, Arc<EmbeddedGpuixRenderer>>,
    created_order: Vec<Arc<EmbeddedGpuixRenderer>>,
    events_tx: Sender<HostEvent>,
}

impl GpuixBridgeState {
    pub fn new(headless: bool, events_tx: Sender<HostEvent>) -> Self {
        Self {
            next_id: 0,
            headless,
            renderers: HashMap::new(),
            created_order: Vec::new(),
            events_tx,
        }
    }

    pub fn create(&mut self, has_callback: bool) -> u32 {
        self.next_id = self.next_id.wrapping_add(1).max(1);
        let id = self.next_id;
        let tx = self.events_tx.clone();
        let cb: Option<gpuix_native::EventCallback> = if has_callback {
            Some(Arc::new(move |payload: EventPayload| {
                if let Ok(payload_json) = serde_json::to_string(&payload) {
                    let _ = tx.send(HostEvent::GpuixEvent {
                        renderer_id: id,
                        payload_json,
                    });
                }
            }))
        } else {
            None
        };
        let renderer = Arc::new(if self.headless {
            EmbeddedGpuixRenderer::new_headless(cb)
        } else {
            EmbeddedGpuixRenderer::new(cb)
        });
        self.renderers.insert(id, renderer.clone());
        self.created_order.push(renderer);
        id
    }

    pub fn get(&self, id: u32) -> Result<Arc<EmbeddedGpuixRenderer>, String> {
        self.renderers
            .get(&id)
            .cloned()
            .ok_or_else(|| format!("Unknown GPUIX renderer handle: {id}"))
    }

    pub fn latest_renderer(&self) -> Option<Arc<EmbeddedGpuixRenderer>> {
        self.created_order.last().cloned()
    }
}

fn js_err(op: &'static str, msg: String) -> rquickjs::Error {
    rquickjs::Error::new_from_js_message("gpuix", op, msg)
}

fn invoke_json(
    state: &Arc<Mutex<GpuixBridgeState>>,
    id: u32,
    method: &str,
    args_json: &str,
) -> Result<String, String> {
    let r = state.lock().unwrap().get(id)?;
    let args: JsonValue = if args_json.is_empty() {
        JsonValue::Null
    } else {
        serde_json::from_str(args_json).map_err(|e| format!("Invalid args JSON for {method}: {e}"))?
    };
    let val = match method {
        "init" => {
            let opts: Option<WindowOptions> = if args.is_null() {
                None
            } else {
                Some(serde_json::from_value(args).map_err(|e| format!("Invalid WindowOptions: {e}"))?)
            };
            r.init(opts)?;
            for font in EMBEDDED_FONTS {
                let _ = r.register_font(font.to_vec());
            }
            JsonValue::Null
        }
        "tick" => json!(r.tick()?),
        "isInitialized" => json!(r.is_initialized()),
        "requiresTick" => json!(r.requires_tick()),
        "getWindowSize" => {
            let force = args.as_bool();
            serde_json::to_value(r.get_window_size(force)?).unwrap_or(JsonValue::Null)
        }
        "isWindowActive" => json!(r.is_window_active()?),
        "isWindowFullscreen" => json!(r.is_window_fullscreen()?),
        "isWindowMaximized" => json!(r.is_window_maximized()?),
        "getWindowInsets" => {
            serde_json::to_value(r.get_window_insets()?).unwrap_or(JsonValue::Null)
        }
        "activateWindow" => {
            r.activate_window()?;
            JsonValue::Null
        }
        "minimizeWindow" => {
            r.minimize_window()?;
            JsonValue::Null
        }
        "zoomWindow" => {
            r.zoom_window()?;
            JsonValue::Null
        }
        "toggleFullscreen" => {
            r.toggle_fullscreen()?;
            JsonValue::Null
        }
        "setWindowTitle" => {
            r.set_window_title(args.as_str().unwrap_or_default().to_string())?;
            JsonValue::Null
        }
        "notify" => {
            let opts: NotificationOptions =
                serde_json::from_value(args).map_err(|e| format!("Invalid NotificationOptions: {e}"))?;
            r.notify(opts)?;
            JsonValue::Null
        }
        "dismissNotification" => {
            r.dismiss_notification(args.as_str().unwrap_or_default().to_string())?;
            JsonValue::Null
        }
        "setAppIdentity" => {
            let identifier = args["identifier"].as_str().unwrap_or_default().to_string();
            let name = args["name"].as_str().unwrap_or_default().to_string();
            r.set_app_identity(identifier, name)?;
            JsonValue::Null
        }
        "onNotificationResponse" => {
            let tx = state.lock().unwrap().events_tx.clone();
            r.on_notification_response(Arc::new(move |resp: NotificationResponse| {
                if let Ok(response_json) = serde_json::to_string(&resp) {
                    let _ = tx.send(HostEvent::NotificationResponse {
                        renderer_id: id,
                        response_json,
                    });
                }
            }))?;
            JsonValue::Null
        }
        "writeToClipboard" => {
            r.write_to_clipboard(args.as_str().unwrap_or_default().to_string())?;
            JsonValue::Null
        }
        "readFromClipboard" => json!(r.read_from_clipboard()?),
        "promptForPaths" => {
            let req_id = args["requestId"].as_u64().unwrap_or(0) as u32;
            let opts: Option<PathPromptOptions> = if args["options"].is_null() {
                None
            } else {
                serde_json::from_value(args["options"].clone()).ok()
            };
            let tx = state.lock().unwrap().events_tx.clone();
            r.prompt_for_paths(
                opts,
                Box::new(move |result| {
                    let _ = tx.send(HostEvent::PathPromptResult {
                        request_id: req_id,
                        result,
                    });
                }),
            );
            JsonValue::Null
        }
        "focusElement" => {
            r.focus_element(args.as_f64().unwrap_or(0.0))?;
            JsonValue::Null
        }
        "focusNext" => {
            r.focus_next()?;
            JsonValue::Null
        }
        "focusPrevious" => {
            r.focus_previous()?;
            JsonValue::Null
        }
        "getFocusedElementId" => json!(r.get_focused_element_id()?),
        "focusNextWithin" => {
            r.focus_next_within(args.as_f64().unwrap_or(0.0))?;
            JsonValue::Null
        }
        "focusPreviousWithin" => {
            r.focus_previous_within(args.as_f64().unwrap_or(0.0))?;
            JsonValue::Null
        }
        "setWindowKeyEvents" => {
            r.set_window_key_events(
                args["keyDown"].as_bool().unwrap_or(false),
                args["keyUp"].as_bool().unwrap_or(false),
                args["eventId"].as_f64().unwrap_or(0.0),
            )?;
            JsonValue::Null
        }
        "blur" => {
            r.blur()?;
            JsonValue::Null
        }
        "setWindowSelectionChange" => {
            r.set_window_selection_change(
                args["enabled"].as_bool().unwrap_or(false),
                args["eventId"].as_f64().unwrap_or(0.0),
            )?;
            JsonValue::Null
        }
        "getSelectedText" => json!(r.get_selected_text()),
        "clearSelection" => {
            r.clear_selection()?;
            JsonValue::Null
        }
        "scrollTo" => {
            r.scroll_to(
                args["elementId"].as_f64().unwrap_or(0.0),
                args["x"].as_f64().unwrap_or(0.0),
                args["y"].as_f64().unwrap_or(0.0),
            )?;
            JsonValue::Null
        }
        "scrollToItem" => {
            r.scroll_to_item(
                args["elementId"].as_f64().unwrap_or(0.0),
                args["index"].as_f64().unwrap_or(0.0),
                args["offsetInItem"].as_f64(),
            )?;
            JsonValue::Null
        }
        "scrollIntoView" => {
            r.scroll_into_view(args.as_f64().unwrap_or(0.0))?;
            JsonValue::Null
        }
        "getListScrollTop" => json!(r.get_list_scroll_top(args.as_f64().unwrap_or(0.0))?),
        "getScrollOffset" => json!(r.get_scroll_offset(args.as_f64().unwrap_or(0.0))?),
        "getScrollState" => {
            serde_json::to_value(r.get_scroll_state(args.as_str().unwrap_or_default().to_string())?)
                .unwrap_or(JsonValue::Null)
        }
        "scrollToId" => json!(r.scroll_to_id(
            args["scrollId"].as_str().unwrap_or_default().to_string(),
            args["x"].as_f64().unwrap_or(0.0),
            args["y"].as_f64().unwrap_or(0.0),
        )?),
        "setMotionValue" => {
            r.set_motion_value(
                args["id"].as_str().unwrap_or_default().to_string(),
                args["value"].as_f64().unwrap_or(0.0),
            )?;
            JsonValue::Null
        }
        "getMotionValue" => {
            json!(r.get_motion_value(args.as_str().unwrap_or_default().to_string())?)
        }
        "animateMotionValue" => {
            r.animate_motion_value(
                args["id"].as_str().unwrap_or_default().to_string(),
                args["specJson"].as_str().unwrap_or_default().to_string(),
            )?;
            JsonValue::Null
        }
        "configureMotionValue" => {
            r.configure_motion_value(
                args["id"].as_str().unwrap_or_default().to_string(),
                args["configJson"].as_str().unwrap_or_default().to_string(),
            )?;
            JsonValue::Null
        }
        "setDebugFrameOverlay" => json!(r.set_debug_frame_overlay(args.as_str().unwrap_or("hidden"))?),
        "cycleDebugFrameOverlay" => json!(r.cycle_debug_frame_overlay()?),
        "getDebugFrameOverlay" => json!(r.get_debug_frame_overlay()?),
        "resetDebugFrameOverlayStats" => {
            r.reset_debug_frame_overlay_stats()?;
            JsonValue::Null
        }
        "getDebugFrameOverlayStats" => {
            serde_json::to_value(r.get_debug_frame_overlay_stats()?).unwrap_or(JsonValue::Null)
        }
        "getPerfMetrics" => {
            serde_json::to_value(r.get_perf_metrics()?).unwrap_or(JsonValue::Null)
        }
        "resetPerfMetrics" => {
            r.reset_perf_metrics()?;
            JsonValue::Null
        }
        "setIncrementalRendering" => json!(r.set_incremental_rendering(args.as_bool())),
        "isIncrementalRenderingEnabled" => json!(r.is_incremental_rendering_enabled()),
        "getAutomationTree" => json!(r.get_automation_tree(args.as_bool())?),
        "getElementBounds" => serde_json::to_value(r.get_element_bounds(
            args["id"].as_f64().unwrap_or(0.0),
            args["forceRender"].as_bool(),
        )?)
        .unwrap_or(JsonValue::Null),
        "getElementsAt" => json!(r.get_elements_at(
            args["x"].as_f64().unwrap_or(0.0),
            args["y"].as_f64().unwrap_or(0.0),
            args["forceRender"].as_bool(),
        )?),
        "getAllText" => json!(r.get_all_text()),
        "getPaintedText" => json!(r.get_painted_text()),
        "getPaintedHighlights" => {
            serde_json::to_value(r.get_painted_highlights()).unwrap_or(JsonValue::Null)
        }
        "simulateKeystrokes" => {
            r.simulate_keystrokes(args.as_str().unwrap_or_default().to_string())?;
            JsonValue::Null
        }
        "simulateKeyDown" => {
            r.simulate_key_down(
                args["keystroke"].as_str().unwrap_or_default().to_string(),
                args["isHeld"].as_bool(),
            )?;
            JsonValue::Null
        }
        "simulateKeyUp" => {
            r.simulate_key_up(args.as_str().unwrap_or_default().to_string())?;
            JsonValue::Null
        }
        "simulateClick" => {
            r.simulate_click(
                args["x"].as_f64().unwrap_or(0.0),
                args["y"].as_f64().unwrap_or(0.0),
                args["button"].as_u64().map(|v| v as u32),
                args["modifiers"].as_str().map(str::to_string),
            )?;
            JsonValue::Null
        }
        "simulateMouseDown" => {
            r.simulate_mouse_down(
                args["x"].as_f64().unwrap_or(0.0),
                args["y"].as_f64().unwrap_or(0.0),
                args["button"].as_u64().map(|v| v as u32),
                args["modifiers"].as_str().map(str::to_string),
            )?;
            JsonValue::Null
        }
        "simulateMouseUp" => {
            r.simulate_mouse_up(
                args["x"].as_f64().unwrap_or(0.0),
                args["y"].as_f64().unwrap_or(0.0),
                args["button"].as_u64().map(|v| v as u32),
                args["modifiers"].as_str().map(str::to_string),
            )?;
            JsonValue::Null
        }
        "simulateMouseMove" => {
            r.simulate_mouse_move(
                args["x"].as_f64().unwrap_or(0.0),
                args["y"].as_f64().unwrap_or(0.0),
                args["pressedButton"].as_u64().map(|v| v as u32),
                args["modifiers"].as_str().map(str::to_string),
            )?;
            JsonValue::Null
        }
        "simulateScrollWheel" => {
            r.simulate_scroll_wheel(
                args["x"].as_f64().unwrap_or(0.0),
                args["y"].as_f64().unwrap_or(0.0),
                args["deltaX"].as_f64().unwrap_or(0.0),
                args["deltaY"].as_f64().unwrap_or(0.0),
                args["modifiers"].as_str().map(str::to_string),
                args["touchPhase"].as_str().map(str::to_string),
            )?;
            JsonValue::Null
        }
        "clockPause" => json!(r.clock_pause()?),
        "clockSet" => json!(r.clock_set(args.as_f64().unwrap_or(0.0))?),
        "clockFastForward" => json!(r.clock_fast_forward(args.as_f64().unwrap_or(0.0))?),
        "clockResume" => json!(r.clock_resume()?),
        other => return Err(format!("Unsupported GpuixRenderer method: {other}")),
    };
    serde_json::to_string(&val).map_err(|e| e.to_string())
}

pub fn register_gpuix_bridge<'js>(
    ctx: &Ctx<'js>,
    globals: &Object<'js>,
    state: Arc<Mutex<GpuixBridgeState>>,
) -> JsResult<()> {
    let obj = Object::new(ctx.clone())?;
    let st = state.clone();
    obj.set(
        "create",
        Function::new(ctx.clone(), move |has_cb: bool| -> u32 {
            st.lock().unwrap().create(has_cb)
        })?,
    )?;
    let st = state.clone();
    obj.set(
        "applyBatch",
        Function::new(ctx.clone(), move |id: u32, json_str: String| -> JsResult<Vec<f64>> {
            let r = st.lock().unwrap().get(id).map_err(|e| js_err("applyBatch", e))?;
            r.apply_batch(&json_str).map_err(|e| js_err("applyBatch", e))
        })?,
    )?;
    let st = state.clone();
    obj.set(
        "tick",
        Function::new(ctx.clone(), move |id: u32| -> JsResult<bool> {
            let r = st.lock().unwrap().get(id).map_err(|e| js_err("tick", e))?;
            r.tick().map_err(|e| js_err("tick", e))
        })?,
    )?;
    let st = state.clone();
    obj.set(
        "call",
        Function::new(ctx.clone(), move |id: u32, method: String, args_json: String| -> JsResult<String> {
            invoke_json(&st, id, &method, &args_json)
                .map_err(|e| js_err("call", format!("{method}: {e}")))
        })?,
    )?;
    let st = state.clone();
    obj.set(
        "setImagePixels",
        Function::new(
            ctx.clone(),
            move |id: u32, elem_id: f64, width: f64, height: f64, pixels: TypedArray<'js, u8>, format: Option<String>| -> JsResult<()> {
                let raw = unsafe { pixels.as_bytes().map(|s| s.to_vec()).unwrap_or_default() };
                let r = st.lock().unwrap().get(id).map_err(|e| js_err("setImagePixels", e))?;
                r.set_image_pixels(elem_id, width, height, &raw, format.as_deref())
                    .map_err(|e| js_err("setImagePixels", e))
            },
        )?,
    )?;
    let st = state.clone();
    obj.set(
        "setImage",
        Function::new(
            ctx.clone(),
            move |id: u32, elem_id: f64, bytes: TypedArray<'js, u8>| -> JsResult<()> {
                let raw = unsafe { bytes.as_bytes().map(|s| s.to_vec()).unwrap_or_default() };
                let r = st.lock().unwrap().get(id).map_err(|e| js_err("setImage", e))?;
                r.set_image(elem_id, raw).map_err(|e| js_err("setImage", e))
            },
        )?,
    )?;
    let st = state;
    obj.set(
        "registerFont",
        Function::new(
            ctx.clone(),
            move |id: u32, bytes: TypedArray<'js, u8>| -> JsResult<()> {
                let raw = unsafe { bytes.as_bytes().map(|s| s.to_vec()).unwrap_or_default() };
                let r = st.lock().unwrap().get(id).map_err(|e| js_err("registerFont", e))?;
                r.register_font(raw).map_err(|e| js_err("registerFont", e))
            },
        )?,
    )?;
    obj.set("isTerminal", Function::new(ctx.clone(), is_terminal_embedded)?)?;
    crate::updater::register_updater_bridge(ctx, &obj)?;
    globals.set("__hausGpuix", obj)?;
    Ok(())
}

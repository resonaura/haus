//! Debug frame overlay and performance metrics methods for [`EmbeddedGpuixRenderer`].

#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use std::sync::mpsc::sync_channel;

use crate::perf::PerfMetrics;
#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use crate::renderer::{recv_ui_response_raw, UiCommand};
#[cfg(target_os = "macos")]
use crate::renderer::{debug_frame_overlay_stats_js, update_window_raw};
use crate::renderer::{
    debug_frame_overlay_mode_name, parse_debug_frame_overlay_mode_str, DebugFrameOverlayStats,
};

use super::EmbeddedGpuixRenderer;

impl EmbeddedGpuixRenderer {
    pub fn set_debug_frame_overlay(&self, mode: &str) -> Result<String, String> {
        let parsed = parse_debug_frame_overlay_mode_str(mode)?;
        if let Some(ref h) = self.headless {
            let name = debug_frame_overlay_mode_name(parsed).to_string();
            h.lock().unwrap().overlay_mode = name.clone();
            return Ok(name);
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |_v, w, _cx| {
            w.set_debug_frame_overlay_mode(parsed);
            debug_frame_overlay_mode_name(w.debug_frame_overlay_mode()).to_string()
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            self.send_ui_command(UiCommand::SetDebugFrameOverlay(parsed))?;
            return self.get_debug_frame_overlay();
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_debug_frame_overlay(&self) -> Result<String, String> {
        if let Some(ref h) = self.headless {
            return Ok(h.lock().unwrap().overlay_mode.clone());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, _cx| {
            debug_frame_overlay_mode_name(w.debug_frame_overlay_mode()).to_string()
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::GetDebugFrameOverlay { response })?;
            return recv_ui_response_raw(receiver, "the debug frame overlay query");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn cycle_debug_frame_overlay(&self) -> Result<String, String> {
        if let Some(ref h) = self.headless {
            let mut s = h.lock().unwrap();
            s.overlay_mode = match s.overlay_mode.as_str() {
                "hidden" => "minimal",
                "minimal" => "full",
                _ => "hidden",
            }
            .to_string();
            return Ok(s.overlay_mode.clone());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, _cx| {
            w.cycle_debug_frame_overlay_mode();
            debug_frame_overlay_mode_name(w.debug_frame_overlay_mode()).to_string()
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::CycleDebugFrameOverlay { response })?;
            return recv_ui_response_raw(receiver, "the debug frame overlay query");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn reset_debug_frame_overlay_stats(&self) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, _cx| w.reset_debug_frame_overlay_stats());
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::ResetDebugFrameOverlayStats);
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_debug_frame_overlay_stats(&self) -> Result<DebugFrameOverlayStats, String> {
        if self.headless.is_some() {
            return Ok(DebugFrameOverlayStats {
                current_ms: None,
                p90_ms: None,
                p99_ms: None,
                max_ms: None,
                frames: 0.0,
                samples: 0.0,
            });
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, _cx| {
            debug_frame_overlay_stats_js(w.debug_frame_overlay_stats())
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::GetDebugFrameOverlayStats { response })?;
            return recv_ui_response_raw(receiver, "the debug frame overlay stats query");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn get_perf_metrics(&self) -> Result<PerfMetrics, String> {
        let retained = self.tree.lock().map(|t| t.elements.len()).unwrap_or(0);
        if self.headless.is_some() {
            return Ok(PerfMetrics {
                retained_elements: retained as f64,
                ..Default::default()
            });
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |_v, w, _cx| crate::perf::snapshot_perf_metrics(w, retained));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let _ = retained;
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::GetPerfMetrics { response })?;
            return recv_ui_response_raw(receiver, "the perf metrics query");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn reset_perf_metrics(&self) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, _cx| crate::perf::reset_perf_metrics(w));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::ResetPerfMetrics { response })?;
            return recv_ui_response_raw(receiver, "the perf metrics reset");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn set_incremental_rendering(&self, enabled: Option<bool>) -> bool {
        gpui::set_incremental_rendering_enabled(enabled);
        gpui::incremental_rendering_enabled()
    }

    pub fn is_incremental_rendering_enabled(&self) -> bool {
        gpui::incremental_rendering_enabled()
    }
}

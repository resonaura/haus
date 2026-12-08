//! Window management, notifications, clipboard, prompts, image uploads, and font registration
//! for [`EmbeddedGpuixRenderer`].

#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use std::sync::atomic::Ordering;
#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use std::sync::mpsc::sync_channel;
use std::sync::Arc;

use crate::notifications::{NotificationOptions, NotificationResponse};
#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use crate::renderer::{recv_ui_response_raw, UiCommand};
#[cfg(target_os = "macos")]
use crate::renderer::{settle_path_prompt_callback, update_window_raw, with_app_raw};
use crate::renderer::{
    raw_dimension_u32, raw_element_id, PathPromptCallback, PathPromptOptions, WindowInsets,
    WindowSize,
};

use super::EmbeddedGpuixRenderer;

impl EmbeddedGpuixRenderer {
    pub fn get_window_size(&self, force_render: Option<bool>) -> Result<WindowSize, String> {
        if let Some(ref headless) = self.headless {
            let state = headless.lock().unwrap();
            return Ok(WindowSize {
                width: state.width,
                height: state.height,
            });
        }
        if force_render == Some(true) {
            self.render_now()?;
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_view, window, _cx| {
            let size = window.viewport_size();
            WindowSize {
                width: f32::from(size.width) as f64,
                height: f32::from(size.height) as f64,
            }
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            if let Some((width, height)) = self.painted_frame.viewport() {
                return Ok(WindowSize { width, height });
            }
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::GetWindowSize { response })?;
            return recv_ui_response_raw(receiver, "the window size query");
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn is_window_active(&self) -> Result<bool, String> {
        if let Some(ref h) = self.headless {
            return Ok(h.lock().unwrap().active);
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_view, window, _cx| window.is_window_active());
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::IsWindowActive { response })?;
            return recv_ui_response_raw(receiver, "window activity");
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Ok(false)
    }

    pub fn is_window_fullscreen(&self) -> Result<bool, String> {
        if let Some(ref h) = self.headless {
            return Ok(h.lock().unwrap().fullscreen);
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_view, window, _cx| window.is_fullscreen());
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::IsWindowFullscreen { response })?;
            return recv_ui_response_raw(receiver, "window fullscreen state");
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Ok(false)
    }

    pub fn is_window_maximized(&self) -> Result<bool, String> {
        if let Some(ref h) = self.headless {
            return Ok(h.lock().unwrap().maximized);
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_view, window, _cx| window.is_maximized());
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::IsWindowMaximized { response })?;
            return recv_ui_response_raw(receiver, "window maximized state");
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Ok(false)
    }

    pub fn get_window_insets(&self) -> Result<WindowInsets, String> {
        if self.headless.is_some() {
            return Ok(WindowInsets::default());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_view, window, _cx| WindowInsets::from_gpui(window.insets()));
        #[cfg(not(target_os = "macos"))]
        Ok(WindowInsets::default())
    }

    pub fn activate_window(&self) -> Result<(), String> {
        if let Some(ref h) = self.headless {
            h.lock().unwrap().active = true;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, cx| {
            cx.activate(true);
            w.activate_window();
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::ActivateWindow);
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn minimize_window(&self) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, _cx| w.minimize_window());
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::MinimizeWindow);
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn zoom_window(&self) -> Result<(), String> {
        if let Some(ref h) = self.headless {
            let mut s = h.lock().unwrap();
            s.maximized = !s.maximized;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, _cx| w.zoom_window());
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::ZoomWindow);
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn toggle_fullscreen(&self) -> Result<(), String> {
        if let Some(ref h) = self.headless {
            let mut s = h.lock().unwrap();
            s.fullscreen = !s.fullscreen;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(|_v, w, _cx| w.toggle_fullscreen());
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::ToggleFullscreen);
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn set_window_title(&self, title: String) -> Result<(), String> {
        if let Some(ref h) = self.headless {
            h.lock().unwrap().title = title;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            view.window_title = title;
            cx.notify();
            window.refresh();
        });
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::SetWindowTitle(title));
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn notify(&self, options: NotificationOptions) -> Result<(), String> {
        self.update_app(move |cx| cx.show_system_notification(options.into_gpui()))
    }

    pub fn dismiss_notification(&self, tag: String) -> Result<(), String> {
        self.update_app(move |cx| cx.dismiss_system_notification(&tag))
    }

    pub fn set_app_identity(&self, identifier: String, name: String) -> Result<(), String> {
        self.update_app(move |cx| cx.set_app_identity(&identifier, &name))
    }

    pub fn on_notification_response(
        &self,
        callback: Arc<dyn Fn(NotificationResponse) + Send + Sync>,
    ) -> Result<(), String> {
        self.update_app(move |cx| {
            cx.on_system_notification_response(move |response, _cx| {
                callback(response.into());
            })
        })
    }

    pub fn write_to_clipboard(&self, text: String) -> Result<(), String> {
        if let Some(ref h) = self.headless {
            h.lock().unwrap().clipboard = Some(text);
            return Ok(());
        }
        self.update_app(move |cx| crate::clipboard::write_text(cx, text))
    }

    pub fn read_from_clipboard(&self) -> Result<Option<String>, String> {
        if let Some(ref h) = self.headless {
            return Ok(h.lock().unwrap().clipboard.clone());
        }
        #[cfg(target_os = "macos")]
        return with_app_raw(|cx| crate::clipboard::read(cx));
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.update_app(move |cx| {
                response.send(crate::clipboard::read(cx)).ok();
            })?;
            return recv_ui_response_raw(receiver, "the clipboard read");
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn prompt_for_paths(
        &self,
        options: Option<PathPromptOptions>,
        callback: PathPromptCallback,
    ) {
        if self.headless.is_some() {
            callback(Ok(None));
            return;
        }
        let options = match PathPromptOptions::to_gpui_raw(options) {
            Ok(options) => options,
            Err(error) => {
                callback(Err(error));
                return;
            }
        };
        #[cfg(target_os = "macos")]
        {
            match with_app_raw(|cx| (cx.background_executor().clone(), cx.prompt_for_paths(options)))
            {
                Ok((executor, receiver)) => {
                    settle_path_prompt_callback(executor, receiver, callback)
                }
                Err(error) => callback(Err(error)),
            }
            return;
        }
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            if !self.ui_running.load(Ordering::Acquire) {
                callback(Err("The GPUI UI thread is not running".to_string()));
                return;
            }
            let sender = self.ui_commands.lock().unwrap().as_ref().cloned();
            let Some(sender) = sender else {
                callback(Err("GPUI application is not initialized".to_string()));
                return;
            };
            if let Err(error) = sender.unbounded_send(UiCommand::PromptForPaths { options, callback })
            {
                if let UiCommand::PromptForPaths { callback, .. } = error.into_inner() {
                    callback(Err("The GPUI UI thread is not running".to_string()));
                }
            }
        }
    }

    pub fn set_image_pixels(
        &self,
        element_id: f64,
        width: f64,
        height: f64,
        pixels: &[u8],
        format: Option<&str>,
    ) -> Result<(), String> {
        let id = raw_element_id(element_id)?;
        let width = raw_dimension_u32(width, "width")?;
        let height = raw_dimension_u32(height, "height")?;
        let format = crate::custom_elements::img::PixelFormat::parse(format)?;
        let bytes = crate::custom_elements::img::copy_pixels_to_bgra(width, height, pixels, format)?;
        if let Some(ref h) = self.headless {
            h.lock().unwrap().images_uploaded += 1;
            return Ok(());
        }
        let format = crate::custom_elements::img::PixelFormat::Bgra;
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            view.set_image_pixels(id, width, height, bytes, format, window, cx)
        })?;
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::SetImagePixels {
                id,
                width,
                height,
                bytes,
                format,
                response,
            })?;
            return recv_ui_response_raw(receiver, "the image pixel upload")?;
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn set_image(&self, element_id: f64, bytes: Vec<u8>) -> Result<(), String> {
        let id = raw_element_id(element_id)?;
        if let Some(ref h) = self.headless {
            h.lock().unwrap().images_uploaded += 1;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| {
            view.set_encoded_image(id, bytes, window, cx)
        })?;
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::SetImage { id, bytes, response })?;
            return recv_ui_response_raw(receiver, "the encoded image upload")?;
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }

    pub fn register_font(&self, bytes: Vec<u8>) -> Result<(), String> {
        if let Some(ref h) = self.headless {
            h.lock().unwrap().registered_fonts += 1;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return update_window_raw(move |view, window, cx| view.register_font(bytes, window, cx))?;
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::RegisterFont { bytes, response })?;
            return recv_ui_response_raw(receiver, "the font registration")?;
        }
        #[cfg(not(any(
            target_os = "macos",
            target_os = "windows",
            target_os = "linux",
            target_os = "freebsd"
        )))]
        Err("Unsupported operating system".to_string())
    }
}

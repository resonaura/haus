//! Pure-Rust embedded host API for `gpuix-native`.
//!
//! Exposes `EmbeddedGpuixRenderer` without N-API dependencies so single-EXE
//! hosts (such as `haus-desktop-xp.exe` running QuickJS-NG) can embed GPUIX
//! directly in-process without dynamically loading a `.node` DLL.

mod automation;
mod controls;
mod debug;
mod window;

#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use futures::channel::mpsc;
use gpui::AppContext as _;
#[cfg(target_os = "macos")]
use std::cell::RefCell;
#[cfg(target_os = "macos")]
use std::rc::Rc;
#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use std::sync::mpsc::sync_channel;
use std::sync::{Arc, Mutex};

use crate::element_tree::EventPayload;
#[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
use crate::renderer::{panic_message, recv_ui_response_raw, run_ui_commands, UiCommand};
#[cfg(target_os = "macos")]
use crate::renderer::{
    invalidate_window_raw, render_window_now, with_app_raw, EmbeddedPlatform, EMBEDDED_PLATFORM,
    GPUI_APP, GPUI_WINDOW,
};
use crate::renderer::{
    apply_batch_to_tree, terminal_requested, to_gpui_window_options, EventCallback, GpuixView,
    WindowOptions, TERMINAL_MODE,
};
use crate::retained_tree::RetainedTree;
use crate::text::SharedSelection;

/// True when the renderer was initialized in terminal mode.
pub fn is_terminal_embedded() -> bool {
    TERMINAL_MODE.load(std::sync::atomic::Ordering::Acquire)
}

#[derive(Debug, Clone)]
pub(crate) struct HeadlessState {
    pub width: f64,
    pub height: f64,
    pub title: String,
    pub active: bool,
    pub fullscreen: bool,
    pub maximized: bool,
    pub clipboard: Option<String>,
    pub overlay_mode: String,
    pub running: bool,
    pub registered_fonts: usize,
    pub images_uploaded: usize,
    pub batch_count: usize,
}

impl Default for HeadlessState {
    fn default() -> Self {
        Self {
            width: 1200.0,
            height: 800.0,
            title: "Haus".to_string(),
            active: true,
            fullscreen: false,
            maximized: false,
            clipboard: None,
            overlay_mode: "hidden".to_string(),
            running: true,
            registered_fonts: 0,
            images_uploaded: 0,
            batch_count: 0,
        }
    }
}

/// Pure-Rust GPUIX renderer for single-EXE embedded JS hosts.
pub struct EmbeddedGpuixRenderer {
    pub(crate) event_callback: Mutex<Option<EventCallback>>,
    pub(crate) tree: Arc<Mutex<RetainedTree>>,
    pub(crate) initialized: Arc<Mutex<bool>>,
    pub(crate) selection: SharedSelection,
    pub(crate) headless: Option<Arc<Mutex<HeadlessState>>>,
    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
    pub(crate) ui_commands: Mutex<Option<mpsc::UnboundedSender<UiCommand>>>,
    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
    pub(crate) painted_frame: crate::automation::SharedPaintedFrame,
    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
    pub(crate) ui_running: Arc<AtomicBool>,
}

impl EmbeddedGpuixRenderer {
    pub fn new(event_callback: Option<EventCallback>) -> Self {
        let _ = env_logger::try_init();
        Self {
            event_callback: Mutex::new(event_callback),
            tree: Arc::new(Mutex::new(RetainedTree::new())),
            initialized: Arc::new(Mutex::new(false)),
            selection: SharedSelection::default(),
            headless: None,
            #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
            ui_commands: Mutex::new(None),
            #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
            painted_frame: crate::automation::SharedPaintedFrame::default(),
            #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
            ui_running: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Creates a headless renderer that applies real retained-tree batches and
    /// dispatches events without opening an OS GUI window (used for tests).
    pub fn new_headless(event_callback: Option<EventCallback>) -> Self {
        let mut renderer = Self::new(event_callback);
        renderer.headless = Some(Arc::new(Mutex::new(HeadlessState::default())));
        renderer
    }

    pub fn is_headless(&self) -> bool {
        self.headless.is_some()
    }

    pub fn emit_event(&self, payload: EventPayload) {
        if let Some(cb) = self.event_callback.lock().unwrap().clone() {
            cb(payload);
        }
    }

    pub fn with_tree<R>(&self, f: impl FnOnce(&RetainedTree) -> R) -> R {
        let tree = self.tree.lock().unwrap();
        f(&tree)
    }

    pub fn headless_batch_count(&self) -> usize {
        self.headless
            .as_ref()
            .map(|h| h.lock().unwrap().batch_count)
            .unwrap_or(0)
    }

    pub fn stop_headless(&self) {
        if let Some(ref h) = self.headless {
            h.lock().unwrap().running = false;
        }
    }

    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
    pub(crate) fn send_ui_command(&self, command: UiCommand) -> Result<(), String> {
        self.ui_commands
            .lock()
            .unwrap()
            .as_ref()
            .ok_or_else(|| "GPUI application is not initialized".to_string())?
            .unbounded_send(command)
            .map_err(|_| "The GPUI UI thread is not running".to_string())
    }

    pub(crate) fn update_app(
        &self,
        update: impl FnOnce(&mut gpui::App) + Send + 'static,
    ) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return with_app_raw(update);
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::UpdateApp(Box::new(update)));
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        {
            let _ = update;
            Err("Unsupported operating system".to_string())
        }
    }

    pub(crate) fn request_invalidate(&self) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        return invalidate_window_raw();
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        return self.send_ui_command(UiCommand::Invalidate);
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub(crate) fn render_now(&self) -> Result<(), String> {
        if self.headless.is_some() {
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        {
            let window = GPUI_WINDOW
                .with(|window| *window.borrow())
                .ok_or_else(|| "GPUI window is not initialized".to_string())?;
            return with_app_raw(|cx| render_window_now(window.into(), cx))?
                .map_err(|error| format!("{error:#}"));
        }
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let (response, receiver) = sync_channel(1);
            self.send_ui_command(UiCommand::RenderNow { response })?;
            return recv_ui_response_raw(receiver, "the forced render");
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn init(&self, options: Option<WindowOptions>) -> Result<(), String> {
        if let Some(ref headless) = self.headless {
            let mut init = self.initialized.lock().unwrap();
            if *init {
                return Err("Renderer is already initialized".to_string());
            }
            let opts = options.unwrap_or_default();
            let mut state = headless.lock().unwrap();
            state.width = opts.width.unwrap_or(1200.0);
            state.height = opts.height.unwrap_or(800.0);
            state.title = opts.title.unwrap_or_else(|| "Haus".to_string());
            state.fullscreen = opts.fullscreen.unwrap_or(false);
            state.maximized = opts.maximized.unwrap_or(false);
            state.running = true;
            *init = true;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        {
            self.init_macos(options)
        }
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            self.init_threaded(options)
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        {
            let _ = options;
            Err("Unsupported operating system".to_string())
        }
    }

    #[cfg(target_os = "macos")]
    fn init_macos(&self, options: Option<WindowOptions>) -> Result<(), String> {
        let options = options.unwrap_or_default();
        if *self.initialized.lock().unwrap() {
            return Err("Renderer is already initialized".to_string());
        }
        if EMBEDDED_PLATFORM.with(|platform| platform.borrow().is_some()) {
            return Err("A GPUI application already exists on this thread".to_string());
        }
        let width = options.width.unwrap_or(800.0);
        let height = options.height.unwrap_or(600.0);
        let title = options.title.clone().unwrap_or_else(|| "Haus".to_string());
        let app_name = options.app_name.clone().unwrap_or_else(|| title.clone());
        let activate = options.focus.unwrap_or(true);
        let terminal = terminal_requested(&options);
        let platform = if terminal {
            EmbeddedPlatform::Terminal(Rc::new(
                gpui_terminal::TerminalPlatform::new_embedded().map_err(|e| format!("{e:#}"))?,
            ))
        } else {
            EmbeddedPlatform::Mac(Rc::new(gpui_macos::MacPlatform::new_embedded()))
        };
        let tree = self.tree.clone();
        let callback = self.event_callback.lock().unwrap().clone();
        let selection = self.selection.clone();
        let opened_window = Rc::new(RefCell::new(None));
        let startup_error = Rc::new(RefCell::new(None));
        let opened_window_for_app = opened_window.clone();
        let startup_error_for_app = startup_error.clone();
        let app = gpui::Application::with_platform(platform.platform())
            .with_quit_mode(gpui::QuitMode::LastWindowClosed);
        let app_handle = app.run_embedded(move |cx: &mut gpui::App| {
            crate::custom_elements::input::init(cx);
            crate::custom_elements::img::init(cx);
            if terminal {
                crate::custom_elements::input::init_terminal(cx);
            } else {
                crate::app_menu::init(&app_name, cx);
            }
            let bounds = gpui::Bounds::centered(
                None,
                gpui::size(gpui::px(width as f32), gpui::px(height as f32)),
                cx,
            );
            match cx.open_window(to_gpui_window_options(&options, bounds), |_window, cx| {
                cx.new(|_| GpuixView::new(tree.clone(), callback.clone(), title, selection.clone()))
            }) {
                Ok(window_handle) => {
                    *opened_window_for_app.borrow_mut() = Some(window_handle);
                    if activate {
                        cx.activate(true);
                    }
                }
                Err(error) => *startup_error_for_app.borrow_mut() = Some(error.to_string()),
            }
        });
        let window_handle = match startup_error.borrow_mut().take() {
            Some(error) => return Err(format!("Failed to open the GPUI window: {error}")),
            None => opened_window
                .borrow_mut()
                .take()
                .ok_or_else(|| "GPUI did not open the application window".to_string())?,
        };
        EMBEDDED_PLATFORM.with(|stored| *stored.borrow_mut() = Some(platform));
        GPUI_APP.with(|a| *a.borrow_mut() = Some(app_handle));
        GPUI_WINDOW.with(|w| *w.borrow_mut() = Some(window_handle));
        TERMINAL_MODE.store(terminal, std::sync::atomic::Ordering::Release);
        *self.initialized.lock().unwrap() = true;
        Ok(())
    }

    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
    fn init_threaded(&self, options: Option<WindowOptions>) -> Result<(), String> {
        let options = options.unwrap_or_default();
        if *self.initialized.lock().unwrap() {
            return Err("Renderer is already initialized".to_string());
        }
        let width = options.width.unwrap_or(800.0);
        let height = options.height.unwrap_or(600.0);
        let title = options.title.clone().unwrap_or_else(|| "Haus".to_string());
        let activate = options.focus.unwrap_or(true);
        let window_options = options.clone();
        let tree = self.tree.clone();
        let selection = self.selection.clone();
        let painted_frame = self.painted_frame.clone();
        let callback = self.event_callback.lock().unwrap().clone();
        let (command_sender, command_receiver) = mpsc::unbounded();
        let (startup_sender, startup_receiver) = sync_channel(1);
        let exit_startup_sender = startup_sender.clone();
        let ui_running = self.ui_running.clone();
        let ui_running_for_run = ui_running.clone();
        let terminal = terminal_requested(&options);
        #[cfg(target_os = "windows")]
        if terminal {
            return Err("Terminal rendering is not supported on Windows".to_string());
        }
        std::thread::Builder::new()
            .name("gpuix-ui".to_string())
            .stack_size(4 * 1024 * 1024)
            .spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
                    let application = if terminal {
                        match gpui_terminal::application() {
                            Ok(app) => app,
                            Err(err) => {
                                startup_sender.send(Err(format!("{err:#}"))).ok();
                                return;
                            }
                        }
                    } else {
                        gpui_platform::application()
                    };
                    #[cfg(target_os = "windows")]
                    let application = gpui_platform::application();
                    application
                        .with_quit_mode(gpui::QuitMode::LastWindowClosed)
                        .run(move |cx| {
                            crate::custom_elements::input::init(cx);
                            crate::custom_elements::img::init(cx);
                            if terminal {
                                crate::custom_elements::input::init_terminal(cx);
                            }
                            let size = gpui::size(gpui::px(width as f32), gpui::px(height as f32));
                            let bounds = if window_options.layer_shell.is_some() {
                                gpui::Bounds {
                                    origin: gpui::point(gpui::px(0.0), gpui::px(0.0)),
                                    size,
                                }
                            } else {
                                gpui::Bounds::centered(None, size, cx)
                            };
                            let window = match cx.open_window(
                                to_gpui_window_options(&window_options, bounds),
                                |_window, cx| {
                                    cx.new(|_| {
                                        let mut view =
                                            GpuixView::new(tree, callback, title, selection);
                                        view.painted_frame = Some(painted_frame);
                                        view
                                    })
                                },
                            ) {
                                Ok(window) => window,
                                Err(error) => {
                                    startup_sender
                                        .send(Err(format!("Failed to open the GPUI window: {error}")))
                                        .ok();
                                    cx.quit();
                                    return;
                                }
                            };
                            cx.spawn(async move |cx| {
                                run_ui_commands(command_receiver, window, cx).await;
                            })
                            .detach();
                            if activate {
                                cx.activate(true);
                            }
                            ui_running_for_run.store(true, Ordering::Release);
                            startup_sender.send(Ok(())).ok();
                        });
                }));
                ui_running.store(false, Ordering::Release);
                let error = match result {
                    Ok(()) => "The GPUI event loop exited before initialization completed".into(),
                    Err(payload) => format!(
                        "The GPUI UI thread panicked during initialization: {}",
                        panic_message(payload)
                    ),
                };
                exit_startup_sender.try_send(Err(error)).ok();
            })
            .map_err(|error| format!("Failed to spawn the GPUI UI thread: {error}"))?;
        startup_receiver
            .recv()
            .map_err(|_| "The GPUI UI thread stopped during initialization".to_string())??;
        *self.ui_commands.lock().unwrap() = Some(command_sender);
        TERMINAL_MODE.store(terminal, std::sync::atomic::Ordering::Release);
        *self.initialized.lock().unwrap() = true;
        Ok(())
    }

    pub fn apply_batch(&self, json: &str) -> Result<Vec<f64>, String> {
        let started = std::time::Instant::now();
        let mut tree = self.tree.lock().unwrap();
        let destroyed = apply_batch_to_tree(&mut tree, json.as_bytes())?;
        let dirty = tree.take_dirty();
        drop(tree);
        crate::perf::record_apply_batch(started.elapsed().as_nanos() as u64);
        if let Some(ref headless) = self.headless {
            headless.lock().unwrap().batch_count += 1;
            return Ok(destroyed);
        }
        if dirty {
            self.request_invalidate()?;
        } else {
            crate::perf::record_noop_batch();
        }
        Ok(destroyed)
    }

    pub fn tick(&self) -> Result<bool, String> {
        if !*self.initialized.lock().unwrap() {
            return Err("Renderer not initialized. Call init() first.".to_string());
        }
        if let Some(ref headless) = self.headless {
            return Ok(headless.lock().unwrap().running);
        }
        #[cfg(target_os = "macos")]
        {
            return Ok(EMBEDDED_PLATFORM.with(|p| {
                p.borrow()
                    .as_ref()
                    .map(|platform| platform.pump_events())
                    .unwrap_or(false)
            }));
        }
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        {
            let running = self.ui_running.load(Ordering::Acquire);
            if !running {
                self.ui_commands.lock().unwrap().take();
            }
            return Ok(running);
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux", target_os = "freebsd")))]
        Err("Unsupported operating system".to_string())
    }

    pub fn is_initialized(&self) -> bool {
        *self.initialized.lock().unwrap()
    }

    pub fn requires_tick(&self) -> bool {
        true
    }
}

impl Drop for EmbeddedGpuixRenderer {
    fn drop(&mut self) {
        if self.headless.is_some() {
            return;
        }
        #[cfg(target_os = "macos")]
        if *self.initialized.lock().unwrap() {
            let _ = EMBEDDED_PLATFORM.try_with(|p| {
                if let Some(platform) = p.borrow().as_ref() {
                    platform.set_wake_hook(None);
                }
            });
        }
        #[cfg(any(target_os = "windows", target_os = "linux", target_os = "freebsd"))]
        self.ui_commands.lock().unwrap().take();
    }
}

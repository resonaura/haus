#![deny(clippy::all)]

#[cfg(all(
    feature = "napi-binding",
    not(all(
        feature = "test-support",
        any(target_os = "macos", target_os = "windows")
    ))
))]
use napi::bindgen_prelude::*;
#[cfg(feature = "napi-binding")]
use napi_derive::napi;

mod accessibility;
#[cfg(target_os = "macos")]
mod app_menu;
mod automation;
pub mod cache;
mod clipboard;
mod color;
mod compositor;
mod custom_elements;
mod diff;
mod element_tree;
#[cfg(feature = "embedded-host")]
pub mod embedded;
mod markdown;
mod motion;
mod motion_values;
// Payloads for GpuixRenderer::notify; the browser build has no desktop notifications.
#[cfg(any(feature = "napi-binding", feature = "embedded-host"))]
pub mod notifications;
pub mod perf;
mod renderer;
// The data model is public so `examples/bench_serde.rs` measures the real
// types instead of a copy that silently drifts from them.
pub mod retained_tree;
mod scroll_shadow;
pub mod scroll_state;
mod sticky;
pub mod style;
mod syntax;
mod text;
mod theme;
mod viewport;
// Desktop N-API only. HTTP goes through reqwest_client, not crates.io reqwest.
#[cfg(all(not(target_family = "wasm"), feature = "napi-binding"))]
mod updater;

#[cfg(all(
    feature = "napi-binding",
    feature = "test-support",
    any(target_os = "macos", target_os = "windows")
))]
mod test_renderer;

pub use custom_elements::{
    custom_surface, register_custom_element, wire_standard_events, CustomElement,
    CustomElementConstructor, CustomElementFactory, CustomRenderContext,
    RegisterCustomElementError,
};
pub use element_tree::*;
#[cfg(feature = "embedded-host")]
pub use embedded::*;
/// The GPUI this renderer is built on. Custom elements must use this copy:
/// a second GPUI in the same addon can't draw into GPUIX's window.
pub use gpui;
#[cfg(any(feature = "napi-binding", feature = "embedded-host"))]
pub use notifications::{NotificationAction, NotificationOptions, NotificationResponse};
pub use perf::PerfMetrics;
pub use renderer::*;
pub use scroll_state::NativeScrollState;
pub use style::*;

#[cfg(all(
    feature = "napi-binding",
    any(
        test,
        not(all(
            feature = "test-support",
            any(target_os = "macos", target_os = "windows")
        ))
    )
))]
const TEST_GPUIX_RENDERER_UNAVAILABLE: &str = concat!(
    "TestGpuixRenderer is macOS and Windows only. ",
    "Linux builds have no test-support because wgpu cannot read a rendered image back yet. ",
    "GpuixRenderer still works on Linux."
);

/// True only when this binary compiled the real GPU test renderer.
#[cfg(feature = "napi-binding")]
#[napi]
pub fn has_test_gpuix_renderer() -> bool {
    cfg!(all(
        feature = "test-support",
        any(target_os = "macos", target_os = "windows")
    ))
}

#[cfg(all(
    feature = "napi-binding",
    not(all(
        feature = "test-support",
        any(target_os = "macos", target_os = "windows")
    ))
))]
#[napi]
pub struct TestGpuixRenderer;

#[cfg(all(
    feature = "napi-binding",
    not(all(
        feature = "test-support",
        any(target_os = "macos", target_os = "windows")
    ))
))]
#[napi]
impl TestGpuixRenderer {
    #[napi(constructor)]
    pub fn new(_width: Option<f64>, _height: Option<f64>) -> Result<Self> {
        Err(Error::from_reason(TEST_GPUIX_RENDERER_UNAVAILABLE))
    }
}

#[cfg(all(test, feature = "napi-binding"))]
mod tests {
    use super::*;

    #[test]
    fn unavailable_message_explains_linux() {
        assert!(TEST_GPUIX_RENDERER_UNAVAILABLE.contains("macOS and Windows only"));
        assert!(TEST_GPUIX_RENDERER_UNAVAILABLE.contains(
            "Linux builds have no test-support because wgpu cannot read a rendered image back yet"
        ));
        assert!(TEST_GPUIX_RENDERER_UNAVAILABLE.contains("GpuixRenderer still works on Linux"));
    }

    #[test]
    fn has_test_gpuix_renderer_matches_real_impl() {
        assert_eq!(
            has_test_gpuix_renderer(),
            cfg!(all(
                feature = "test-support",
                any(target_os = "macos", target_os = "windows")
            ))
        );
    }

    #[cfg(not(all(
        feature = "test-support",
        any(target_os = "macos", target_os = "windows")
    )))]
    #[test]
    fn stub_constructor_explains_why() {
        match TestGpuixRenderer::new(None, None) {
            Ok(_) => panic!("stub constructor must fail"),
            Err(err) => assert!(
                err.to_string().contains(TEST_GPUIX_RENDERER_UNAVAILABLE),
                "{err}"
            ),
        }
    }
}

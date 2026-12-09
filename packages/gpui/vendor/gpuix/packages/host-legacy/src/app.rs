/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

use std::borrow::Cow;
use std::sync::Arc;

use gpui::{
    App, Bounds, ClipboardItem, Context, FocusHandle, KeyDownEvent, MouseButton, Render,
    SharedString, TitlebarOptions, Window, WindowBounds, WindowOptions, div, linear_color_stop,
    linear_gradient, prelude::*, px, rgb, rgba, size,
};

const IBM_PLEX_SANS_REGULAR: &[u8] =
    include_bytes!("../../../../gpui/assets/fonts/ibm-plex-sans/IBMPlexSans-Regular.ttf");
const IBM_PLEX_SANS_SEMIBOLD: &[u8] =
    include_bytes!("../../../../gpui/assets/fonts/ibm-plex-sans/IBMPlexSans-SemiBold.ttf");
const LILEX_REGULAR: &[u8] =
    include_bytes!("../../../../gpui/assets/fonts/lilex/Lilex-Regular.ttf");

/// Bundled Haus UI fonts registered automatically into GPUIX on legacy Windows.
pub const EMBEDDED_FONTS: &[&[u8]] = &[
    IBM_PLEX_SANS_REGULAR,
    IBM_PLEX_SANS_SEMIBOLD,
    LILEX_REGULAR,
];

struct LegacyShellView {
    focus_handle: FocusHandle,
    click_count: usize,
    typed_text: String,
    clipboard_status: SharedString,
}

impl LegacyShellView {
    fn new(cx: &mut Context<Self>) -> Self {
        Self {
            focus_handle: cx.focus_handle(),
            click_count: 0,
            typed_text: String::new(),
            clipboard_status: "Clipboard idle".into(),
        }
    }

    fn handle_key_down(&mut self, event: &KeyDownEvent, _window: &mut Window, cx: &mut Context<Self>) {
        match event.keystroke.key.as_str() {
            "backspace" => {
                self.typed_text.pop();
            }
            "escape" => {
                self.typed_text.clear();
            }
            "space" => {
                self.typed_text.push(' ');
            }
            _ => {
                if let Some(ch) = &event.keystroke.key_char {
                    self.typed_text.push_str(ch);
                }
            }
        }
        cx.notify();
    }
}

impl Render for LegacyShellView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let typed_preview: SharedString = if self.typed_text.is_empty() {
            "Type here to verify Win32 keyboard, dead-key, and IME input…".into()
        } else {
            self.typed_text.clone().into()
        };

        div()
            .id("haus-legacy-root")
            .track_focus(&self.focus_handle)
            .on_key_down(cx.listener(Self::handle_key_down))
            .flex()
            .flex_col()
            .size_full()
            .p_6()
            .gap_4()
            .bg(rgb(0x101214))
            .font_family("IBM Plex Sans")
            .text_color(rgb(0xf4f6f8))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .p_5()
                    .rounded(px(16.0))
                    .shadow_lg()
                    .border_1()
                    .border_color(rgba(0xffffff28))
                    .bg(linear_gradient(
                        135.0,
                        linear_color_stop(rgba(0x284b8cff), 0.0),
                        linear_color_stop(rgba(0x1b2738ff), 1.0),
                    ))
                    .child(
                        div()
                            .text_xl()
                            .child("Haus Desktop — Legacy Windows (Phase 1)"),
                    )
                    .child(
                        div()
                            .text_sm()
                            .text_color(rgba(0xe0e8f5cc))
                            .child(
                                "NT 5.1+ LegacyWindowsPlatform • gpui_soft + GDI BitBlt • CosmicTextSystem • TLS 1.3 X25519MLKEM768",
                            ),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_row()
                    .gap_3()
                    .child(
                        div()
                            .id("increment-btn")
                            .px_4()
                            .py_2()
                            .rounded(px(10.0))
                            .bg(rgb(0x2563eb))
                            .border_1()
                            .border_color(rgba(0xffffff33))
                            .cursor_pointer()
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(|this, _, window, cx| {
                                    window.focus(&this.focus_handle, cx);
                                    this.click_count += 1;
                                    cx.notify();
                                }),
                            )
                            .child(format!("Clicks: {}", self.click_count)),
                    )
                    .child(
                        div()
                            .id("copy-btn")
                            .px_4()
                            .py_2()
                            .rounded(px(10.0))
                            .bg(rgb(0x1e293b))
                            .border_1()
                            .border_color(rgba(0xffffff26))
                            .cursor_pointer()
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(|this, _, _, cx| {
                                    let sample = format!("Haus XP clicks={}", this.click_count);
                                    cx.write_to_clipboard(ClipboardItem::new_string(sample.clone()));
                                    this.clipboard_status = format!("Copied: {sample}").into();
                                    cx.notify();
                                }),
                            )
                            .child("Copy"),
                    )
                    .child(
                        div()
                            .id("paste-btn")
                            .px_4()
                            .py_2()
                            .rounded(px(10.0))
                            .bg(rgb(0x1e293b))
                            .border_1()
                            .border_color(rgba(0xffffff26))
                            .cursor_pointer()
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(|this, _, _, cx| {
                                    this.clipboard_status = match cx
                                        .read_from_clipboard()
                                        .and_then(|item| item.text())
                                    {
                                        Some(text) => format!("Pasted: {text}").into(),
                                        None => "Clipboard empty".into(),
                                    };
                                    cx.notify();
                                }),
                            )
                            .child("Paste"),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .p_4()
                    .rounded(px(12.0))
                    .bg(rgb(0x171b21))
                    .border_1()
                    .border_color(rgba(0xffffff1a))
                    .child(
                        div()
                            .font_family("Lilex")
                            .text_sm()
                            .text_color(rgb(0x93c5fd))
                            .child(typed_preview),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(rgba(0xcbd5e1aa))
                            .child(self.clipboard_status.clone()),
                    ),
            )
    }
}

/// Boots the Phase 1 GPUI desktop window backed by `gpui_windows_legacy` on Windows
/// (or native `gpui_macos` / `gpui_linux` when run on the developer host).
pub fn run_legacy_gpui_app() {
    #[cfg(feature = "target-win95")]
    let http_client: Arc<dyn http_client::HttpClient> =
        Arc::new(crate::net::win95::Win95HttpClient::new());
    #[cfg(not(feature = "target-win95"))]
    let http_client: Arc<dyn http_client::HttpClient> =
        Arc::new(reqwest_client::ReqwestClient::new());
    gpui_platform::application()
        .with_http_client(http_client)
        .run(|cx: &mut App| {
            let _ = cx.text_system().add_fonts(vec![
                Cow::Borrowed(IBM_PLEX_SANS_REGULAR),
                Cow::Borrowed(IBM_PLEX_SANS_SEMIBOLD),
                Cow::Borrowed(LILEX_REGULAR),
            ]);

            let bounds = Bounds::centered(None, size(px(860.0), px(540.0)), cx);
            let _ = cx.open_window(
                WindowOptions {
                    window_bounds: Some(WindowBounds::Windowed(bounds)),
                    titlebar: Some(TitlebarOptions {
                        title: Some("Haus — Legacy Windows (Phase 1)".into()),
                        appears_transparent: false,
                        traffic_light_position: None,
                    }),
                    window_min_size: Some(size(px(480.0), px(320.0))),
                    ..Default::default()
                },
                |window, cx| {
                    let view = cx.new(LegacyShellView::new);
                    let focus_handle = view.read(cx).focus_handle.clone();
                    window.focus(&focus_handle, cx);
                    view
                },
            );
            cx.activate(true);
        });
}

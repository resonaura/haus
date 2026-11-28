// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
use super::CustomRenderContext;
pub(super) fn apply_pixel_aspect_ratio<E: gpui::Styled>(
    mut el: E,
    style: &crate::style::StyleDesc,
) -> E {
    // Preserve explicit pixel box ratio over GPUI's intrinsic image aspect override.
    if let (
        Some(crate::style::DimensionValue::Pixels(width)),
        Some(crate::style::DimensionValue::Pixels(height)),
    ) = (style.width.as_ref(), style.height.as_ref())
    {
        if *width > 0.0 && *height > 0.0 {
            el = el.aspect_ratio((*width as f32) / (*height as f32));
        }
    }
    el
}

pub(super) fn apply_img_corners<E: gpui::Styled>(
    mut el: E,
    style: Option<&crate::style::StyleDesc>,
) -> E {
    let Some(style) = style else {
        return el;
    };
    if let Some(radius) = style.border_radius {
        el = el.rounded(gpui::px(radius as f32));
    }
    if let Some(radius) = style.border_top_left_radius {
        el = el.rounded_tl(gpui::px(radius as f32));
    }
    if let Some(radius) = style.border_top_right_radius {
        el = el.rounded_tr(gpui::px(radius as f32));
    }
    if let Some(radius) = style.border_bottom_left_radius {
        el = el.rounded_bl(gpui::px(radius as f32));
    }
    if let Some(radius) = style.border_bottom_right_radius {
        el = el.rounded_br(gpui::px(radius as f32));
    }
    if let Some(smoothing) = style.corner_smoothing {
        if smoothing.is_finite() {
            el = el.corner_smoothing((smoothing as f32).clamp(0.0, 1.0));
        }
    }
    el
}

pub(super) fn img_fallback(
    ctx: &CustomRenderContext,
    alt: &str,
    message: &str,
) -> gpui::AnyElement {
    use gpui::prelude::*;

    let mut fallback = super::super::custom_surface(
        gpui::div()
            .id(gpui::SharedString::from(format!("__gpuix_img_{}", ctx.id)))
            .flex()
            .items_center()
            .justify_center()
            .bg(gpui::rgba(0x1f2230ff))
            .border(gpui::px(1.0))
            .border_color(gpui::rgba(0x5d6481ff))
            .text_color(gpui::rgba(0xa4accdff)),
        ctx,
    );
    fallback =
        crate::accessibility::apply_accessibility(fallback, ctx.props, Some(gpui::Role::Image));
    fallback = crate::accessibility::apply_image_label(fallback, ctx.props, alt);
    fallback
        .child(ctx.chrome_text(message.to_string(), None))
        .into_any_element()
}

pub(super) fn img_loading_placeholder(ctx: &CustomRenderContext, alt: &str) -> gpui::AnyElement {
    use gpui::prelude::*;

    let element_id = gpui::SharedString::from(format!("__gpuix_img_{}", ctx.id));
    let mut el = gpui::div().id(element_id);
    if let Some(style) = ctx.style {
        el = crate::renderer::apply_interactive_styles(el, style);
        el = apply_pixel_aspect_ratio(el, style);
    }
    let mut el = crate::accessibility::apply_accessibility(el, ctx.props, Some(gpui::Role::Image));
    el = crate::accessibility::apply_image_label(el, ctx.props, alt);
    let el = super::super::wire_standard_events(el, ctx);
    crate::automation::track_own_bounds(el, ctx.id).into_any_element()
}

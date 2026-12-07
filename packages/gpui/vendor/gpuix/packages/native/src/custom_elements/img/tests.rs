// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
use super::*;

fn test_render_image(width: u32, height: u32) -> Arc<gpui::RenderImage> {
    let len = (width as usize) * (height as usize) * 4;
    Arc::new(gpui::RenderImage::from_bgra(width, height, vec![255u8; len]).unwrap())
}

#[test]
fn only_http_urls_become_uri_sources() {
    assert!(http_image_uri("https://example.test/a.png").is_some());
    assert!(http_image_uri("HTTP://localhost:9/a.png").is_some());
    assert!(http_image_uri("HTTPS://example.test/a.png").is_some());
    assert!(http_image_uri("/tmp/a.png").is_none());
    assert!(http_image_uri("data:image/png;base64,xx").is_none());
    assert!(http_image_uri("file:///tmp/a.png").is_none());
    assert!(http_image_uri("https://").is_none());
    assert!(http_image_uri("http://").is_none());
}

#[test]
fn preserves_displayed_image_while_next_src_loads() {
    let cache = new_shared_cache();
    let mut el = ImgElement::new(cache.clone());
    let first_key = ImageCacheKey::new(ImageSourceKind::Data, "data:image/jpeg;base64,frame1");
    let first_img = cache
        .borrow_mut()
        .insert_or_acquire(first_key, test_render_image(32, 32));
    el.displayed = Some(ActiveImg {
        key: Some(first_key),
        image: first_img.clone(),
    });
    el.src_raw_key = Some(first_key);

    el.set_prop("src", serde_json::json!("data:image/jpeg;base64,frame2"));
    assert!(el.displayed.is_some());
    assert_eq!(el.displayed.as_ref().unwrap().image.id, first_img.id);
    assert!(el.pending.is_some());
    assert!(!el.empty_src);
    assert!(!el.load_failed);
}

#[test]
fn destroy_releases_displayed_image_to_pending_drops() {
    let cache = new_shared_cache();
    let mut el = ImgElement::new(cache.clone());
    let key = ImageCacheKey::new(ImageSourceKind::Data, "data:image/jpeg;base64,bigframe");
    let img = cache
        .borrow_mut()
        .insert_or_acquire(key, test_render_image(512, 512));
    el.displayed = Some(ActiveImg {
        key: Some(key),
        image: img,
    });
    el.destroy();
    assert_eq!(cache.borrow().len(), 0);
    assert_eq!(cache.borrow().pending_drop_count(), 1);
}

#[test]
fn copy_pixels_to_bgra_flips_and_swizzles_bottom_up_buffers() {
    // 2x2 image: bottom row (y=0 in GL) is pixel A(10,20,30,255), B(40,50,60,255)
    //            top row    (y=1 in GL) is pixel C(70,80,90,255), D(100,110,120,255)
    let bgra_bottom_up = vec![
        10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255,
    ];
    let out_bgra =
        copy_pixels_to_bgra(2, 2, &bgra_bottom_up, PixelFormat::BgraBottomUp).unwrap();
    assert_eq!(
        out_bgra,
        vec![70, 80, 90, 255, 100, 110, 120, 255, 10, 20, 30, 255, 40, 50, 60, 255]
    );

    let out_rgba =
        copy_pixels_to_bgra(2, 2, &bgra_bottom_up, PixelFormat::RgbaBottomUp).unwrap();
    assert_eq!(
        out_rgba,
        vec![90, 80, 70, 255, 120, 110, 100, 255, 30, 20, 10, 255, 60, 50, 40, 255]
    );
}

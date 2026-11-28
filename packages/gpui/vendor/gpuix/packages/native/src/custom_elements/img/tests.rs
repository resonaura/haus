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

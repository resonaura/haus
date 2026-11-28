// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
use super::{CustomElement, CustomElementFactory, ImgElement, SharedImgCache, SvgElement};
pub struct ImgFactory {
    cache: SharedImgCache,
}

impl ImgFactory {
    pub fn new(cache: SharedImgCache) -> Self {
        Self { cache }
    }
}

impl CustomElementFactory for ImgFactory {
    fn element_type(&self) -> &str {
        "img"
    }

    fn create(&self, _id: u64) -> Box<dyn CustomElement> {
        Box::new(ImgElement::new(self.cache.clone()))
    }
}

pub struct SvgFactory;

impl CustomElementFactory for SvgFactory {
    fn element_type(&self) -> &str {
        "svg"
    }

    fn create(&self, _id: u64) -> Box<dyn CustomElement> {
        Box::new(SvgElement::default())
    }
}

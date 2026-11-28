//! Subtree and deferred-portal layer cache records and key hashing.

use std::cell::RefCell;
use std::hash::{Hash, Hasher};
use std::ops::Range;
use std::rc::Rc;

use gpui::{
    Bounds, ContentMask, EntityId, IsZero, PaintIndex, Pixels, Point, PrepaintStateIndex, Size,
    Style, TextStyle, Window,
};
use rustc_hash::{FxHashMap, FxHashSet, FxHasher};

pub(crate) use super::element::CachedSubtreeElement;
use crate::automation::bounds_range_translatable_axes;
use crate::renderer::Inherited;
use crate::retained_tree::RetainedTree;
use crate::text::paint::TextPaintCheckpoint;

/// Minimum retained element count for an interior container to maintain a replay boundary.
pub(crate) const MIN_INTERIOR_SUBTREE_ELEMENTS: u32 = 8;

/// Synthetic cache slot ID reserved for the hoisted background window layer.
pub(crate) const BACKGROUND_LAYER_CACHE_ID: u64 = u64::MAX - 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct SubtreeCacheKey {
    pub revision: u64,
    pub scroll_hash: u64,
    pub inherited_hash: u64,
    pub focus_hash: u64,
    pub portals_hash: u64,
    pub motion_epoch: u64,
    pub pointer_hash: u64,
}

#[derive(Clone)]
pub(crate) struct SubtreeFallbackSpec {
    pub element_id: u64,
    pub is_background_layer: bool,
    pub hoist_portals: bool,
    pub inherited: Inherited,
}

pub(crate) struct SubtreeRecord {
    pub key: SubtreeCacheKey,
    pub recorded_frame: u64,
    pub painted_frame: Option<u64>,
    pub bounds: Bounds<Pixels>,
    pub raw_origin: Point<f32>,
    pub raw_device_size: Size<f32>,
    pub recorded_scroll_offset: Point<Pixels>,
    pub content_mask: ContentMask<Pixels>,
    pub text_style: TextStyle,
    pub rem_size: Pixels,
    pub scale_bits: u32,
    pub opacity: f32,
    pub outer_style: Style,
    pub accessed_entities: FxHashSet<EntityId>,
    pub prepaint_range: Range<PrepaintStateIndex>,
    pub paint_range: Range<PaintIndex>,
    pub bounds_log_range: Range<usize>,
    pub text_paint_range: (TextPaintCheckpoint, TextPaintCheckpoint),
    pub element_count: u64,
    pub replayable: bool,
    pub prepaint_translatable: (bool, bool),
    pub translatable_x: bool,
    pub translatable_y: bool,
}

#[derive(Default)]
pub(crate) struct SubtreeCache {
    pub(crate) records: FxHashMap<u64, SubtreeRecord>,
    pub last_root_layout_revision: Option<u64>,
    pub last_viewport_bits: Option<(u32, u32, u32, u32)>,
    pub replayed_subtrees_this_frame: u64,
    pub replayed_elements_this_frame: u64,
}

impl SubtreeCache {
    pub fn begin_frame(&mut self) {
        self.replayed_subtrees_this_frame = 0;
        self.replayed_elements_this_frame = 0;
    }

    pub fn prune_missing(&mut self, keep: impl Fn(u64) -> bool) {
        self.records
            .retain(|&id, _| id == BACKGROUND_LAYER_CACHE_ID || keep(id));
    }

    pub fn clear(&mut self) {
        self.records.clear();
        self.last_root_layout_revision = None;
        self.last_viewport_bits = None;
    }

    #[allow(clippy::too_many_arguments)]
    pub fn finish_recorded_paint(
        &mut self,
        cache_id: u64,
        paint_range: Range<PaintIndex>,
        bounds_range: Range<usize>,
        text_range: (TextPaintCheckpoint, TextPaintCheckpoint),
        bounds: Bounds<Pixels>,
        opacity: f32,
        mask: ContentMask<Pixels>,
        window: &Window,
    ) {
        let (px, py) = eval_paint_axes(&paint_range, bounds_range.clone(), bounds, mask, window);
        if let Some(r) = self.records.get_mut(&cache_id) {
            r.paint_range = paint_range;
            r.bounds_log_range = bounds_range;
            r.text_paint_range = text_range;
            r.opacity = opacity;
            r.painted_frame = Some(window.drawn_frames());
            r.translatable_x = r.replayable && r.prepaint_translatable.0 && px;
            r.translatable_y = r.replayable && r.prepaint_translatable.1 && py;
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn finish_replayed_paint(
        &mut self,
        cache_id: u64,
        new_paint: Range<PaintIndex>,
        new_bounds: Range<usize>,
        new_text: (TextPaintCheckpoint, TextPaintCheckpoint),
        bounds: Bounds<Pixels>,
        moved: bool,
        mask: ContentMask<Pixels>,
        window: &Window,
    ) {
        let axes = moved.then(|| eval_paint_axes(&new_paint, new_bounds.clone(), bounds, mask, window));
        if let Some(r) = self.records.get_mut(&cache_id) {
            r.paint_range = new_paint;
            r.bounds_log_range = new_bounds;
            r.text_paint_range = new_text;
            r.painted_frame = Some(window.drawn_frames());
            if let Some((px, py)) = axes {
                r.translatable_x = r.replayable && r.prepaint_translatable.0 && px;
                r.translatable_y = r.replayable && r.prepaint_translatable.1 && py;
            }
        }
    }

    /// Returns `(outer_style, raw_device_size, element_count)` when `cache_id` can replay.
    pub fn can_replay(
        &self,
        cache_id: u64,
        key: &SubtreeCacheKey,
        current_scroll_offset: Point<Pixels>,
        window: &Window,
    ) -> Option<(Style, Size<f32>, u64)> {
        let record = self.records.get(&cache_id)?;
        if !record.replayable
            || &record.key != key
            || record.painted_frame != Some(record.recorded_frame)
            || !window.can_replay_subtree(record.recorded_frame)
            || record.rem_size != window.rem_size()
            || record.scale_bits != window.scale_factor().to_bits()
            || window.has_any_dirty_view(&record.accessed_entities)
        {
            return None;
        }
        let scroll_delta = current_scroll_offset - record.recorded_scroll_offset;
        if !scroll_delta.is_zero() {
            let scale = window.scale_factor();
            let dx_dp = f32::from(scroll_delta.x) * scale;
            let dy_dp = f32::from(scroll_delta.y) * scale;
            if (dx_dp != 0.0 && !record.translatable_x)
                || (dy_dp != 0.0 && !record.translatable_y)
            {
                return None;
            }
            if (dx_dp - dx_dp.round()).abs() > 1e-3 || (dy_dp - dy_dp.round()).abs() > 1e-3 {
                return None;
            }
        }
        Some((
            record.outer_style.clone(),
            record.raw_device_size,
            record.element_count,
        ))
    }
}

pub(crate) type SharedSubtreeCache = Rc<RefCell<SubtreeCache>>;

#[inline]
pub(crate) fn canonical_origin_bits(origin: Point<f32>) -> (u32, u32) {
    let x = if origin.x == 0.0 { 0 } else { origin.x.to_bits() };
    let y = if origin.y == 0.0 { 0 } else { origin.y.to_bits() };
    (x, y)
}

#[inline]
fn same_subpixel_phase(a: f32, b: f32) -> bool {
    let diff = (a.rem_euclid(1.0) - b.rem_euclid(1.0)).abs();
    diff <= 1e-3 || (1.0 - diff) <= 1e-3
}

#[inline]
pub(crate) fn can_translate_geometry(
    record: &SubtreeRecord,
    bounds: Bounds<Pixels>,
    raw_origin: Point<f32>,
    scale_factor: f32,
    window: &Window,
) -> Option<Point<Pixels>> {
    let delta = bounds.origin - record.bounds.origin;
    if record.bounds == bounds
        && canonical_origin_bits(record.raw_origin) == canonical_origin_bits(raw_origin)
        && record.content_mask == window.content_mask()
    {
        return Some(Point::default());
    }
    if record.bounds.size != bounds.size
        || window.has_active_element_transform()
        || !same_subpixel_phase(raw_origin.x, record.raw_origin.x)
        || !same_subpixel_phase(raw_origin.y, record.raw_origin.y)
    {
        return None;
    }
    let dx_dp = f32::from(delta.x) * scale_factor;
    let dy_dp = f32::from(delta.y) * scale_factor;
    if (dx_dp.abs() > 1e-4 && !record.translatable_x)
        || (dy_dp.abs() > 1e-4 && !record.translatable_y)
    {
        return None;
    }
    if (dx_dp - dx_dp.round()).abs() > 1e-3 || (dy_dp - dy_dp.round()).abs() > 1e-3 {
        return None;
    }
    Some(delta)
}

pub(crate) struct ScopedScrollHashes {
    pub root_hash: u64,
    pub any_settling: bool,
    pub per_subtree_hash: FxHashMap<u64, u64>,
    pub settling_ancestors: FxHashSet<u64>,
}

pub(crate) fn compute_scoped_scroll_hashes(
    tree: &RetainedTree,
    handles: &std::collections::HashMap<u64, gpui::ScrollHandle>,
    now_ms: f64,
    last_scroll_activity_ms: &mut FxHashMap<u64, (u32, u32, f64)>,
) -> ScopedScrollHashes {
    let mut ids: Vec<u64> = handles.keys().copied().collect();
    ids.sort_unstable();
    let mut root_hasher = FxHasher::default();
    let mut any_settling = false;
    let mut per_subtree_hash = FxHashMap::default();
    let mut settling_ancestors = FxHashSet::default();

    for id in ids {
        let Some(handle) = handles.get(&id) else {
            continue;
        };
        let off = handle.offset();
        let b = handle.bounds();
        let pending = handle.has_pending_scroll();
        let ox = f32::from(off.x).to_bits();
        let oy = f32::from(off.y).to_bits();
        let bw = f32::from(b.size.width).to_bits();
        let bh = f32::from(b.size.height).to_bits();
        id.hash(&mut root_hasher);
        ox.hash(&mut root_hasher);
        oy.hash(&mut root_hasher);
        bw.hash(&mut root_hasher);
        bh.hash(&mut root_hasher);
        pending.hash(&mut root_hasher);

        let mut single_hasher = FxHasher::default();
        id.hash(&mut single_hasher);
        ox.hash(&mut single_hasher);
        oy.hash(&mut single_hasher);
        bw.hash(&mut single_hasher);
        bh.hash(&mut single_hasher);
        pending.hash(&mut single_hasher);
        let single_hash = single_hasher.finish().max(1);

        let mut this_settling = pending;
        match last_scroll_activity_ms.get_mut(&id) {
            Some(entry) => {
                if entry.0 != ox || entry.1 != oy {
                    *entry = (ox, oy, now_ms);
                    this_settling = true;
                } else if now_ms - entry.2 < 220.0 {
                    this_settling = true;
                }
            }
            None => {
                last_scroll_activity_ms.insert(id, (ox, oy, -1000.0));
            }
        }
        if this_settling {
            any_settling = true;
        }

        let mut curr = Some(id);
        while let Some(cid) = curr {
            let slot = per_subtree_hash.entry(cid).or_insert(0u64);
            *slot = slot.rotate_left(13) ^ single_hash;
            if this_settling {
                settling_ancestors.insert(cid);
            }
            curr = tree.elements.get(&cid).and_then(|el| el.parent);
        }
    }

    ScopedScrollHashes {
        root_hash: root_hasher.finish(),
        any_settling,
        per_subtree_hash,
        settling_ancestors,
    }
}

pub(crate) fn hash_inherited(inherited: &Inherited) -> u64 {
    let mut hasher = FxHasher::default();
    inherited.selectable.hash(&mut hasher);
    inherited.selection_wash.h.to_bits().hash(&mut hasher);
    inherited.selection_wash.s.to_bits().hash(&mut hasher);
    inherited.selection_wash.l.to_bits().hash(&mut hasher);
    inherited.selection_wash.a.to_bits().hash(&mut hasher);
    match &inherited.highlight {
        Some(ctx) => (std::sync::Arc::as_ptr(ctx) as usize).hash(&mut hasher),
        None => 0usize.hash(&mut hasher),
    }
    hasher.finish()
}

pub(crate) fn hash_focus(keyboard_focus: Option<&[u64]>, dim_enabled: bool) -> u64 {
    let mut hasher = FxHasher::default();
    dim_enabled.hash(&mut hasher);
    if let Some(path) = keyboard_focus {
        path.hash(&mut hasher);
    }
    hasher.finish()
}

fn eval_paint_axes(
    paint_range: &Range<PaintIndex>,
    bounds_range: Range<usize>,
    bounds: Bounds<Pixels>,
    mask: ContentMask<Pixels>,
    window: &Window,
) -> (bool, bool) {
    let (px, py) = window.paint_range_translatable_axes(paint_range, mask);
    if !px && !py {
        return (false, false);
    }
    let (bx, by) = bounds_range_translatable_axes(bounds_range, bounds, mask.bounds);
    (px && bx, py && by)
}

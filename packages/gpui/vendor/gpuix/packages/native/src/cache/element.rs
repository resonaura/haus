//! `CachedSubtreeElement`: GPUI `Element` wrapper that records and replays
//! `prepaint` / `paint` ranges and synchronized GPUIX side tables in `O(1)`.

use gpui::{
    AnyElement, App, Bounds, ContentMask, Element, ElementId, EntityId, GlobalElementId,
    InspectorElementId, IntoElement, IsZero, LayoutId, PaintIndex, Pixels, Point, Size, Style,
    WeakEntity, Window,
};
use rustc_hash::FxHashSet;

use super::subtree::{
    can_translate_geometry, SharedSubtreeCache, SubtreeCacheKey, SubtreeFallbackSpec,
    SubtreeRecord,
};
use crate::automation::{bounds_log_len, replay_bounds_range_translated};
use crate::renderer::GpuixView;
use crate::text::paint::{
    replay_text_paint_range_translated, text_paint_checkpoint, TextPaintCheckpoint,
};

enum SubtreeMode {
    Record {
        inner: Option<AnyElement>,
        base_outer_style: Style,
        blocked: bool,
        element_count: u64,
    },
    Replay {
        outer_style: Style,
        raw_device_size: Size<f32>,
        weak_view: WeakEntity<GpuixView>,
        fallback: SubtreeFallbackSpec,
    },
}

pub(crate) struct CachedSubtreeElement {
    cache_id: u64,
    key: SubtreeCacheKey,
    scroll_offset: Point<Pixels>,
    cache: SharedSubtreeCache,
    gpuix_view_id: EntityId,
    mode: SubtreeMode,
}

impl CachedSubtreeElement {
    #[allow(clippy::too_many_arguments)]
    pub fn recording(
        cache_id: u64,
        key: SubtreeCacheKey,
        scroll_offset: Point<Pixels>,
        cache: SharedSubtreeCache,
        gpuix_view_id: EntityId,
        inner: AnyElement,
        base_outer_style: Style,
        blocked: bool,
        element_count: u64,
    ) -> Self {
        Self {
            cache_id,
            key,
            scroll_offset,
            cache,
            gpuix_view_id,
            mode: SubtreeMode::Record {
                inner: Some(inner),
                base_outer_style,
                blocked,
                element_count,
            },
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn replaying(
        cache_id: u64,
        key: SubtreeCacheKey,
        scroll_offset: Point<Pixels>,
        cache: SharedSubtreeCache,
        gpuix_view_id: EntityId,
        outer_style: Style,
        raw_device_size: Size<f32>,
        weak_view: WeakEntity<GpuixView>,
        fallback: SubtreeFallbackSpec,
    ) -> Self {
        Self {
            cache_id,
            key,
            scroll_offset,
            cache,
            gpuix_view_id,
            mode: SubtreeMode::Replay {
                outer_style,
                raw_device_size,
                weak_view,
                fallback,
            },
        }
    }
}

pub(crate) enum SubtreeLayoutState {
    Recorded {
        layout_id: LayoutId,
        inner: AnyElement,
        layout_entities: FxHashSet<EntityId>,
        base_outer_style: Style,
        blocked: bool,
        element_count: u64,
    },
    Replaying {
        layout_id: LayoutId,
        weak_view: WeakEntity<GpuixView>,
        fallback: SubtreeFallbackSpec,
    },
}

pub(crate) enum SubtreePrepaintState {
    Painted(AnyElement),
    Replayed {
        delta: Point<Pixels>,
        old_mask: ContentMask<Pixels>,
    },
}

impl IntoElement for CachedSubtreeElement {
    type Element = Self;

    fn into_element(self) -> Self::Element {
        self
    }
}

impl Element for CachedSubtreeElement {
    type RequestLayoutState = SubtreeLayoutState;
    type PrepaintState = SubtreePrepaintState;

    fn id(&self) -> Option<ElementId> {
        match self.mode {
            SubtreeMode::Record { .. } => None,
            SubtreeMode::Replay { .. } => Some(ElementId::Integer(self.cache_id | (1_u64 << 63))),
        }
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        let mode = std::mem::replace(
            &mut self.mode,
            SubtreeMode::Record {
                inner: None,
                base_outer_style: Style::default(),
                blocked: true,
                element_count: 0,
            },
        );
        match mode {
            SubtreeMode::Record {
                mut inner,
                base_outer_style,
                blocked,
                element_count,
            } => {
                let mut element = inner.take().expect("recording subtree has inner element");
                let (layout_id, layout_entities) =
                    cx.detect_accessed_entities(|cx| element.request_layout(window, cx));
                (
                    layout_id,
                    SubtreeLayoutState::Recorded {
                        layout_id,
                        inner: element,
                        layout_entities,
                        base_outer_style,
                        blocked,
                        element_count,
                    },
                )
            }
            SubtreeMode::Replay {
                outer_style,
                raw_device_size,
                weak_view,
                fallback,
            } => {
                let layout_id = window.request_replayed_layout(outer_style, raw_device_size);
                (
                    layout_id,
                    SubtreeLayoutState::Replaying {
                        layout_id,
                        weak_view,
                        fallback,
                    },
                )
            }
        }
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        request_layout: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        let content_mask = window.content_mask();
        let text_style = window.text_style();
        let rem_size = window.rem_size();
        let scale_factor = window.scale_factor();
        let scale_bits = scale_factor.to_bits();

        match request_layout {
            SubtreeLayoutState::Recorded {
                layout_id,
                inner,
                layout_entities,
                base_outer_style,
                blocked,
                element_count,
            } => {
                let (raw_origin, raw_device_size) = window.raw_layout_geometry(*layout_id);
                let prepaint_start = window.prepaint_checkpoint();
                let (_, prepaint_entities) =
                    cx.detect_accessed_entities(|cx| inner.prepaint(window, cx));
                let prepaint_end = window.prepaint_checkpoint();

                let mut accessed = std::mem::take(layout_entities);
                accessed.extend(prepaint_entities);
                accessed.remove(&self.gpuix_view_id);

                let has_deferred = prepaint_start.has_deferred_draws(&prepaint_end);
                let replayable = !*blocked && !has_deferred;
                let range = prepaint_start..prepaint_end;
                let prepaint_translatable = if replayable && !window.has_active_element_transform()
                {
                    window.prepaint_range_translatable_axes(&range, content_mask.bounds)
                } else {
                    (false, false)
                };

                self.cache.borrow_mut().records.insert(
                    self.cache_id,
                    SubtreeRecord {
                        key: self.key,
                        recorded_frame: window.drawn_frames(),
                        painted_frame: None,
                        bounds,
                        raw_origin,
                        raw_device_size,
                        recorded_scroll_offset: self.scroll_offset,
                        content_mask,
                        text_style,
                        rem_size,
                        scale_bits,
                        opacity: window.element_opacity(),
                        outer_style: base_outer_style.clone(),
                        accessed_entities: accessed,
                        prepaint_range: range,
                        paint_range: PaintIndex::default()..PaintIndex::default(),
                        bounds_log_range: 0..0,
                        text_paint_range: (
                            TextPaintCheckpoint::default(),
                            TextPaintCheckpoint::default(),
                        ),
                        element_count: *element_count,
                        replayable,
                        prepaint_translatable,
                        translatable_x: false,
                        translatable_y: false,
                    },
                );

                let dummy = gpui::Empty.into_any_element();
                SubtreePrepaintState::Painted(std::mem::replace(inner, dummy))
            }
            SubtreeLayoutState::Replaying {
                layout_id,
                weak_view,
                fallback,
            } => {
                let (raw_origin, raw_device_size) = window.raw_layout_geometry(*layout_id);
                let replay_check = {
                    let cache = self.cache.borrow();
                    cache.records.get(&self.cache_id).and_then(|record| {
                        let base_valid = record.replayable
                            && record.key == self.key
                            && record.painted_frame == Some(record.recorded_frame)
                            && window.can_replay_subtree(record.recorded_frame)
                            && record.text_style == text_style
                            && record.rem_size == rem_size
                            && record.scale_bits == scale_bits
                            // Recorded glyph colors include the inherited alpha. A replay
                            // cannot recover their original coverage after an ancestor fades.
                            && (record.opacity - window.element_opacity()).abs() <= 1e-5
                            && !window.has_any_dirty_view(&record.accessed_entities);
                        if !base_valid {
                            return None;
                        }
                        let delta = can_translate_geometry(
                            record,
                            bounds,
                            raw_origin,
                            scale_factor,
                            window,
                        )?;
                        Some((
                            record.prepaint_range.clone(),
                            record.accessed_entities.clone(),
                            record.element_count,
                            delta,
                            record.content_mask,
                        ))
                    })
                };

                if let Some((prepaint_range, accessed_entities, element_count, delta, old_mask)) =
                    replay_check
                {
                    let new_range = window.replay_prepaint_translated(
                        prepaint_range,
                        delta,
                        old_mask,
                        &accessed_entities,
                        cx,
                    );
                    let prepaint_ok = if !window.has_active_element_transform() {
                        window.prepaint_range_translatable_axes(&new_range, content_mask.bounds)
                    } else {
                        (false, false)
                    };
                    let mut cache = self.cache.borrow_mut();
                    if let Some(record) = cache.records.get_mut(&self.cache_id) {
                        record.prepaint_range = new_range;
                        record.recorded_frame = window.drawn_frames();
                        record.bounds = bounds;
                        record.raw_origin = raw_origin;
                        record.recorded_scroll_offset = self.scroll_offset;
                        record.content_mask = content_mask;
                        record.prepaint_translatable = prepaint_ok;
                    }
                    cache.replayed_subtrees_this_frame =
                        cache.replayed_subtrees_this_frame.saturating_add(1);
                    cache.replayed_elements_this_frame = cache
                        .replayed_elements_this_frame
                        .saturating_add(element_count);
                    crate::perf::add_frame_replayed_stats(1, element_count);
                    return SubtreePrepaintState::Replayed { delta, old_mask };
                }

                let fallback_spec = fallback.clone();
                let view_handle = weak_view.clone();
                let prepaint_start = window.prepaint_checkpoint();
                let (built_opt, mut accessed) = cx.detect_accessed_entities(|cx| {
                    let built = view_handle
                        .update(cx, |view, cx| {
                            view.build_fallback_subtree(&fallback_spec, bounds.size, window, cx)
                        })
                        .ok();
                    built.map(|(mut element, base_style, _blocked, count)| {
                        element.layout_as_root(bounds.size.into(), window, cx);
                        element.prepaint_at(bounds.origin, window, cx);
                        (element, base_style, count)
                    })
                });
                let prepaint_end = window.prepaint_checkpoint();
                accessed.remove(&self.gpuix_view_id);
                window.mark_faded_view(self.gpuix_view_id);

                if let Some((element, outer_style, count)) = built_opt {
                    self.cache.borrow_mut().records.insert(
                        self.cache_id,
                        SubtreeRecord {
                            key: self.key,
                            recorded_frame: window.drawn_frames(),
                            painted_frame: None,
                            bounds,
                            raw_origin,
                            raw_device_size,
                            recorded_scroll_offset: self.scroll_offset,
                            content_mask,
                            text_style,
                            rem_size,
                            scale_bits,
                            opacity: window.element_opacity(),
                            outer_style,
                            accessed_entities: accessed,
                            prepaint_range: prepaint_start..prepaint_end,
                            paint_range: PaintIndex::default()..PaintIndex::default(),
                            bounds_log_range: 0..0,
                            text_paint_range: (
                                TextPaintCheckpoint::default(),
                                TextPaintCheckpoint::default(),
                            ),
                        element_count: count,
                        replayable: false,
                        prepaint_translatable: (false, false),
                        translatable_x: false,
                        translatable_y: false,
                    },
                );
                SubtreePrepaintState::Painted(element)
                } else {
                    SubtreePrepaintState::Painted(gpui::Empty.into_any_element())
                }
            }
        }
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        _request_layout: &mut Self::RequestLayoutState,
        prepaint: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        let opacity = window.element_opacity();
        let current_mask = window.content_mask();
        match prepaint {
            SubtreePrepaintState::Painted(element) => {
                let paint_start = window.paint_checkpoint();
                let bounds_start = bounds_log_len();
                let text_start = text_paint_checkpoint();
                element.paint(window, cx);
                self.cache.borrow_mut().finish_recorded_paint(
                    self.cache_id,
                    paint_start..window.paint_checkpoint(),
                    bounds_start..bounds_log_len(),
                    (text_start, text_paint_checkpoint()),
                    bounds,
                    opacity,
                    current_mask,
                    window,
                );
            }
            SubtreePrepaintState::Replayed { delta, old_mask } => {
                let (delta, old_mask) = (*delta, *old_mask);
                let ranges = self.cache.borrow().records.get(&self.cache_id).map(|r| {
                    (
                        r.paint_range.clone(),
                        r.bounds_log_range.clone(),
                        r.text_paint_range,
                        r.opacity,
                    )
                });
                if let Some((paint_r, bounds_r, (t_start, t_end), prev_op)) = ranges {
                    let (dx, dy) = (f32::from(delta.x), f32::from(delta.y));
                    let new_paint = window.replay_paint_translated(paint_r, delta, old_mask);
                    let new_bounds =
                        replay_bounds_range_translated(bounds_r, f64::from(dx), f64::from(dy));
                    let new_text = replay_text_paint_range_translated(&t_start, &t_end, dx, dy);
                    if (prev_op - opacity).abs() > 1e-5 {
                        window.mark_faded_view(self.gpuix_view_id);
                    }
                    let moved = !delta.is_zero() || old_mask != current_mask;
                    self.cache.borrow_mut().finish_replayed_paint(
                        self.cache_id,
                        new_paint,
                        new_bounds,
                        new_text,
                        bounds,
                        moved,
                        current_mask,
                        window,
                    );
                }
            }
        }
    }
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#include "vision.hpp"
#include <algorithm>
#include <cmath>

namespace haus::vision {

float compute_overlap(const Rect& a, const Rect& b) noexcept {
  const int x1 = std::max(a.x1, b.x1);
  const int y1 = std::max(a.y1, b.y1);
  const int x2 = std::min(a.x2, b.x2);
  const int y2 = std::min(a.y2, b.y2);

  const int intersection_w = std::max(0, x2 - x1);
  const int intersection_h = std::max(0, y2 - y1);
  const int intersection = intersection_w * intersection_h;

  if (intersection <= 0) return 0.0f;

  const int area_a = (a.x2 - a.x1) * (a.y2 - a.y1);
  const int area_b = (b.x2 - b.x1) * (b.y2 - b.y1);
  const int union_area = area_a + area_b - intersection;

  return (union_area > 0) ? static_cast<float>(intersection) / static_cast<float>(union_area) : 0.0f;
}

NormalizedRect normalize_rect(const Rect& box, int width, int height) noexcept {
  const float inv_w = width > 0 ? 1.0f / static_cast<float>(width) : 0.0f;
  const float inv_h = height > 0 ? 1.0f / static_cast<float>(height) : 0.0f;
  const Rect clamped = clamp_rect(box, width, height);
  return {
    .x1 = std::clamp(static_cast<float>(clamped.x1) * inv_w, 0.0f, 1.0f),
    .y1 = std::clamp(static_cast<float>(clamped.y1) * inv_h, 0.0f, 1.0f),
    .x2 = std::clamp(static_cast<float>(clamped.x2) * inv_w, 0.0f, 1.0f),
    .y2 = std::clamp(static_cast<float>(clamped.y2) * inv_h, 0.0f, 1.0f),
  };
}

Rect clamp_rect(const Rect& box, int width, int height) noexcept {
  const int x1 = std::clamp(box.x1, 0, width);
  const int y1 = std::clamp(box.y1, 0, height);
  const int x2 = std::clamp(box.x2, x1, width);
  const int y2 = std::clamp(box.y2, y1, height);
  return {.x1 = x1, .y1 = y1, .x2 = x2, .y2 = y2};
}

bool target_enabled(const VisionConfig& config, const std::string& kind) noexcept {
  if (config.targets.empty()) {
    if (config.mode == "motion") return kind == "motion";
    return kind == "person" || kind == "pet" || kind == "vehicle" || kind == "package";
  }
  for (const auto& target : config.targets) {
    if (target == kind) return true;
    if (target == "animal" && kind == "pet") return true;
  }
  return false;
}

bool MovementTracks::update(const std::vector<Rect>& boxes) {
  std::vector<Track> next_tracks;
  bool detected = false;

  for (const auto& box : boxes) {
    float best_overlap = 0.0f;
    const Track* best_prev = nullptr;

    for (const auto& prev : tracks_) {
      const float ov = compute_overlap(prev.box, box);
      if (ov > best_overlap) {
        best_overlap = ov;
        best_prev = &prev;
      }
    }

    const Point2D center{
      static_cast<float>(box.x1 + box.x2) * 0.5f,
      static_cast<float>(box.y1 + box.y2) * 0.5f,
    };

    Track new_track;
    new_track.box = box;

    if (best_prev != nullptr && best_overlap > 0.1f) {
      new_track.points = best_prev->points;
      new_track.points.push_back(center);
      if (new_track.points.size() > 5) {
        new_track.points.erase(new_track.points.begin());
      }
    } else {
      new_track.points.push_back(center);
    }

    if (new_track.points.size() >= 3) {
      const auto& p_start = new_track.points.front();
      const auto& p_end = new_track.points.back();
      const float dx = p_end.x - p_start.x;
      const float dy = p_end.y - p_start.y;
      const float distance = std::sqrt(dx * dx + dy * dy);

      float path = 0.0f;
      for (size_t i = 1; i < new_track.points.size(); ++i) {
        const float seg_dx = new_track.points[i].x - new_track.points[i - 1].x;
        const float seg_dy = new_track.points[i].y - new_track.points[i - 1].y;
        path += std::sqrt(seg_dx * seg_dx + seg_dy * seg_dy);
      }

      if (distance >= 12.0f && (distance / std::max(1.0f, path)) >= 0.65f) {
        detected = true;
      }
    }

    next_tracks.push_back(std::move(new_track));
  }

  tracks_ = std::move(next_tracks);
  return detected;
}

std::vector<Detection> ObjectTracker::update(std::vector<Detection> detections, uint64_t frame_index) {
  std::vector<bool> track_used(tracks_.size(), false);
  std::vector<Detection> results;
  results.reserve(detections.size());

  const float diag = std::sqrt(static_cast<float>(WIDTH * WIDTH + HEIGHT * HEIGHT));

  for (auto& det : detections) {
    det.box = clamp_rect(det.box, WIDTH, HEIGHT);
    det.frame_index = frame_index;
    if (det.label.empty()) det.label = det.kind;

    int best_idx = -1;
    float best_score = 0.0f;
    const float cx = static_cast<float>(det.box.x1 + det.box.x2) * 0.5f;
    const float cy = static_cast<float>(det.box.y1 + det.box.y2) * 0.5f;

    for (size_t i = 0; i < tracks_.size(); ++i) {
      if (track_used[i]) continue;
      const auto& prev = tracks_[i];
      if (prev.kind != det.kind) continue;

      const float ov = compute_overlap(prev.box, det.box);
      const float pcx = static_cast<float>(prev.box.x1 + prev.box.x2) * 0.5f;
      const float pcy = static_cast<float>(prev.box.y1 + prev.box.y2) * 0.5f;
      const float dist = std::sqrt((cx - pcx) * (cx - pcx) + (cy - pcy) * (cy - pcy)) / diag;

      float score = 0.0f;
      if (ov >= 0.12f) {
        score = ov + std::max(0.0f, 0.25f - dist);
      } else if (dist <= 0.18f) {
        score = 0.18f - dist;
      }
      if (score > best_score) {
        best_score = score;
        best_idx = static_cast<int>(i);
      }
    }

    if (best_idx >= 0) {
      auto& state = tracks_[static_cast<size_t>(best_idx)];
      track_used[static_cast<size_t>(best_idx)] = true;
      const float ov = compute_overlap(state.box, det.box);
      state.stationary_frames = (ov >= 0.80f) ? (state.stationary_frames + 1) : 0;
      state.box = det.box;
      state.missed_frames = 0;
      state.seen_frames++;
      if (det.confidence >= state.best_confidence) {
        state.best_confidence = det.confidence;
        state.label = det.label;
      }
      // Latch the strongest recognized known person identity onto the track.
      if (!det.person_id.empty() && det.person_score >= state.person_score) {
        state.person_id = det.person_id;
        state.person_name = det.person_name;
        state.person_score = det.person_score;
      } else if (det.person_id.empty() && !state.person_id.empty()) {
        det.person_id = state.person_id;
        det.person_name = state.person_name;
        det.person_score = state.person_score;
      }

      det.track_id = state.id;
      det.stationary_frames = std::max(det.stationary_frames, state.stationary_frames);
      results.push_back(std::move(det));
    } else {
      TrackState fresh;
      fresh.id = next_id_++;
      fresh.kind = det.kind;
      fresh.label = det.label;
      fresh.box = det.box;
      fresh.best_confidence = det.confidence;
      fresh.person_id = det.person_id;
      fresh.person_name = det.person_name;
      fresh.person_score = det.person_score;
      fresh.stationary_frames = det.stationary_frames;
      fresh.missed_frames = 0;
      fresh.seen_frames = 1;

      det.track_id = fresh.id;
      tracks_.push_back(std::move(fresh));
      track_used.push_back(true);
      results.push_back(std::move(det));
    }
  }

  for (size_t i = 0; i < tracks_.size(); ++i) {
    if (!track_used[i]) tracks_[i].missed_frames++;
  }
  tracks_.erase(
    std::remove_if(
      tracks_.begin(),
      tracks_.end(),
      [](const TrackState& s) { return s.missed_frames > 4; }
    ),
    tracks_.end()
  );

  // Keep track buffer bounded even in very busy scenes.
  if (tracks_.size() > 32) {
    tracks_.erase(tracks_.begin(), tracks_.begin() + static_cast<ptrdiff_t>(tracks_.size() - 32));
  }

  return results;
}

} // namespace haus::vision

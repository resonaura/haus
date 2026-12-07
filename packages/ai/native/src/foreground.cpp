/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#include "vision.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>

namespace haus::vision {

namespace {

void bgr_to_gray(const uint8_t* bgr, uint8_t* gray) noexcept {
  for (int i = 0; i < PIXELS; ++i) {
    const int base = i * 3;
    const int b = bgr[base + 0];
    const int g = bgr[base + 1];
    const int r = bgr[base + 2];
    gray[i] = static_cast<uint8_t>((29 * b + 150 * g + 77 * r) >> 8);
  }
}

// 5x5 separable Gaussian blur with 1D kernel [1, 4, 6, 4, 1] / 16 using pre-allocated scratch.
void gaussian_blur_5x5(const uint8_t* src, uint16_t* temp, uint8_t* dst) noexcept {
  for (int y = 0; y < HEIGHT; ++y) {
    const int row = y * WIDTH;
    for (int x = 0; x < WIDTH; ++x) {
      const int xm2 = x > 1 ? x - 2 : 0;
      const int xm1 = x > 0 ? x - 1 : 0;
      const int xp1 = x + 1 < WIDTH ? x + 1 : WIDTH - 1;
      const int xp2 = x + 2 < WIDTH ? x + 2 : WIDTH - 1;
      temp[row + x] = static_cast<uint16_t>(
        src[row + xm2] + 4 * src[row + xm1] + 6 * src[row + x] + 4 * src[row + xp1] + src[row + xp2]
      );
    }
  }

  for (int y = 0; y < HEIGHT; ++y) {
    const int ym2 = (y > 1 ? y - 2 : 0) * WIDTH;
    const int ym1 = (y > 0 ? y - 1 : 0) * WIDTH;
    const int y0 = y * WIDTH;
    const int yp1 = (y + 1 < HEIGHT ? y + 1 : HEIGHT - 1) * WIDTH;
    const int yp2 = (y + 2 < HEIGHT ? y + 2 : HEIGHT - 1) * WIDTH;

    for (int x = 0; x < WIDTH; ++x) {
      const uint32_t val =
        static_cast<uint32_t>(temp[ym2 + x]) + 4u * temp[ym1 + x] + 6u * temp[y0 + x] +
        4u * temp[yp1 + x] + static_cast<uint32_t>(temp[yp2 + x]);
      dst[y0 + x] = static_cast<uint8_t>(val >> 8);
    }
  }
}

// 3x3 Morphological Open (Erode then Dilate) with reusable buffer.
void morphology_open_3x3(const uint8_t* src, uint8_t* eroded, uint8_t* dst) noexcept {
  std::memset(eroded, 0, PIXELS);
  for (int y = 1; y < HEIGHT - 1; ++y) {
    const int row = y * WIDTH;
    for (int x = 1; x < WIDTH - 1; ++x) {
      if (src[row + x] == 255 &&
          src[row - WIDTH + x - 1] == 255 && src[row - WIDTH + x] == 255 && src[row - WIDTH + x + 1] == 255 &&
          src[row + x - 1] == 255 && src[row + x + 1] == 255 &&
          src[row + WIDTH + x - 1] == 255 && src[row + WIDTH + x] == 255 && src[row + WIDTH + x + 1] == 255) {
        eroded[row + x] = 255;
      }
    }
  }

  std::memset(dst, 0, PIXELS);
  for (int y = 1; y < HEIGHT - 1; ++y) {
    const int row = y * WIDTH;
    for (int x = 1; x < WIDTH - 1; ++x) {
      if (eroded[row + x] == 255) {
        dst[row - WIDTH + x - 1] = 255;
        dst[row - WIDTH + x] = 255;
        dst[row - WIDTH + x + 1] = 255;
        dst[row + x - 1] = 255;
        dst[row + x] = 255;
        dst[row + x + 1] = 255;
        dst[row + WIDTH + x - 1] = 255;
        dst[row + WIDTH + x] = 255;
        dst[row + WIDTH + x + 1] = 255;
      }
    }
  }
}

struct Component {
  Rect box;
  int area = 0;
};

std::vector<Component> extract_components(
  const uint8_t* mask,
  std::vector<int>& labels,
  std::vector<int>& queue
) {
  std::fill(labels.begin(), labels.end(), 0);
  std::vector<Component> components;
  int next_label = 1;

  for (int y = 0; y < HEIGHT; ++y) {
    const int row = y * WIDTH;
    for (int x = 0; x < WIDTH; ++x) {
      const int idx = row + x;
      if (mask[idx] != 255 || labels[idx] != 0) continue;

      const int cur_label = next_label++;
      labels[idx] = cur_label;
      queue.clear();
      queue.push_back(idx);

      int min_x = x, max_x = x;
      int min_y = y, max_y = y;
      int area = 0;

      size_t head = 0;
      while (head < queue.size()) {
        const int cur_idx = queue[head++];
        const int cy = cur_idx / WIDTH;
        const int cx = cur_idx - cy * WIDTH;
        area++;

        if (cx < min_x) min_x = cx;
        if (cx > max_x) max_x = cx;
        if (cy < min_y) min_y = cy;
        if (cy > max_y) max_y = cy;

        if (cx > 0) {
          const int n = cur_idx - 1;
          if (mask[n] == 255 && labels[n] == 0) { labels[n] = cur_label; queue.push_back(n); }
        }
        if (cx + 1 < WIDTH) {
          const int n = cur_idx + 1;
          if (mask[n] == 255 && labels[n] == 0) { labels[n] = cur_label; queue.push_back(n); }
        }
        if (cy > 0) {
          const int n = cur_idx - WIDTH;
          if (mask[n] == 255 && labels[n] == 0) { labels[n] = cur_label; queue.push_back(n); }
        }
        if (cy + 1 < HEIGHT) {
          const int n = cur_idx + WIDTH;
          if (mask[n] == 255 && labels[n] == 0) { labels[n] = cur_label; queue.push_back(n); }
        }
      }

      components.push_back({
        .box = Rect{.x1 = min_x, .y1 = min_y, .x2 = max_x + 1, .y2 = max_y + 1},
        .area = area,
      });
    }
  }

  return components;
}

// Computes Sobel edge density inside a box to reject soft shadows/glare as packages.
float box_edge_strength(const uint8_t* gray, const Rect& box) noexcept {
  const int x1 = std::max(1, box.x1);
  const int y1 = std::max(1, box.y1);
  const int x2 = std::min(WIDTH - 1, box.x2);
  const int y2 = std::min(HEIGHT - 1, box.y2);
  if (x2 <= x1 || y2 <= y1) return 0.0f;

  int strong = 0;
  int total = 0;
  for (int y = y1; y < y2; ++y) {
    const int row = y * WIDTH;
    for (int x = x1; x < x2; ++x) {
      const int gx = std::abs(static_cast<int>(gray[row + x + 1]) - static_cast<int>(gray[row + x - 1]));
      const int gy = std::abs(static_cast<int>(gray[row + WIDTH + x]) - static_cast<int>(gray[row - WIDTH + x]));
      if (gx + gy >= 26) strong++;
      total++;
    }
  }
  return total > 0 ? static_cast<float>(strong) / static_cast<float>(total) : 0.0f;
}

} // namespace

ForegroundGate::ForegroundGate()
  : gray_raw_(PIXELS, 0),
    blur_temp_(PIXELS, 0),
    gray_blurred_(PIXELS, 0),
    diff_(PIXELS, 0),
    abs_diff_(PIXELS, 0),
    raw_mask_(PIXELS, 0),
    eroded_(PIXELS, 0),
    mask_(PIXELS, 0),
    labels_(PIXELS, 0) {
  bfs_queue_.reserve(4096);
}

void ForegroundGate::reset() noexcept {
  background_.clear();
  quiet_background_.clear();
  parcel_candidates_.clear();
  frames_ = 0;
  held_ = 0;
  quiet_streak_ = 0;
  fast_skip_counter_ = 0;
}

bool ForegroundGate::update(const uint8_t* bgr_data, std::vector<Rect>& moving_boxes) {
  moving_boxes.clear();

  bgr_to_gray(bgr_data, gray_raw_.data());

  // Pi fast-path: strided coarse diff check skips blur/morphology/BFS on quiet static scenes.
  if (frames_ > 6 && held_ == 0 && !background_.empty()) {
    int coarse_hits = 0;
    for (int y = 2; y < HEIGHT - 2; y += 4) {
      const int row = y * WIDTH;
      for (int x = 2; x < WIDTH - 2; x += 4) {
        const float d = std::abs(static_cast<float>(gray_raw_[row + x]) - background_[row + x]);
        if (d > 11.0f) {
          coarse_hits++;
          if (coarse_hits >= 4) break;
        }
      }
      if (coarse_hits >= 4) break;
    }
    if (coarse_hits < 4) {
      frames_++;
      quiet_streak_++;
      fast_skip_counter_++;
      if ((fast_skip_counter_ & 3) == 0) {
        for (int i = 0; i < PIXELS; ++i) {
          background_[i] = 0.88f * background_[i] + 0.12f * static_cast<float>(gray_raw_[i]);
        }
      }
      return false;
    }
  }

  gaussian_blur_5x5(gray_raw_.data(), blur_temp_.data(), gray_blurred_.data());

  frames_++;
  if (background_.empty()) {
    background_.resize(PIXELS);
    quiet_background_.resize(PIXELS);
    for (int i = 0; i < PIXELS; ++i) {
      const float val = static_cast<float>(gray_blurred_[i]);
      background_[i] = val;
      quiet_background_[i] = val;
    }
    return false;
  }

  // O(N) L1-cache histogram for median shift ([-255..255] mapped to [0..510]).
  std::array<uint32_t, 511> diff_hist{};
  for (int i = 0; i < PIXELS; ++i) {
    const int d = std::clamp(
      static_cast<int>(std::lround(static_cast<float>(gray_blurred_[i]) - background_[i])),
      -255,
      255
    );
    diff_[i] = static_cast<int16_t>(d);
    diff_hist[static_cast<size_t>(d + 255)]++;
  }

  int shift = 0;
  uint32_t acc = 0;
  constexpr uint32_t half_pixels = static_cast<uint32_t>(PIXELS / 2);
  for (int bin = 0; bin < 511; ++bin) {
    acc += diff_hist[static_cast<size_t>(bin)];
    if (acc > half_pixels) {
      shift = bin - 255;
      break;
    }
  }

  int uniform_count = 0;
  std::array<uint32_t, 256> abs_hist{};
  for (int i = 0; i < PIXELS; ++i) {
    const int ad = std::min(255, std::abs(static_cast<int>(diff_[i]) - shift));
    abs_diff_[i] = static_cast<uint8_t>(ad);
    abs_hist[static_cast<size_t>(ad)]++;
    if (ad < 8) uniform_count++;
  }
  const float uniform = static_cast<float>(uniform_count) / static_cast<float>(PIXELS);

  // Reject sudden exposure changes / lights switching / IR transitions.
  if (std::abs(shift) > 12 && uniform > 0.8f) {
    for (int i = 0; i < PIXELS; ++i) {
      const float val = static_cast<float>(gray_blurred_[i]);
      background_[i] = val;
      quiet_background_[i] = val;
    }
    held_ = 0;
    quiet_streak_ = 0;
    parcel_candidates_.clear();
    return false;
  }

  // Noise floor: 25th percentile via 256-bin histogram.
  int noise = 0;
  acc = 0;
  constexpr uint32_t quarter_pixels = static_cast<uint32_t>(PIXELS / 4);
  for (int bin = 0; bin < 256; ++bin) {
    acc += abs_hist[static_cast<size_t>(bin)];
    if (acc > quarter_pixels) {
      noise = bin;
      break;
    }
  }

  const int threshold = std::max(12, noise * 3 + 6);
  for (int i = 0; i < PIXELS; ++i) {
    raw_mask_[i] = (static_cast<int>(abs_diff_[i]) > threshold) ? 255 : 0;
  }

  morphology_open_3x3(raw_mask_.data(), eroded_.data(), mask_.data());
  auto components = extract_components(mask_.data(), labels_, bfs_queue_);

  int largest = 0;
  int non_zero = 0;
  for (const auto& comp : components) {
    if (comp.area > largest) largest = comp.area;
    non_zero += comp.area;
  }

  const float ratio = static_cast<float>(non_zero) / static_cast<float>(PIXELS);
  constexpr float min_motion_ratio = 0.002f;
  constexpr float max_motion_ratio = 0.90f;
  const bool moving = (frames_ > 4) && (ratio > min_motion_ratio) && (ratio < max_motion_ratio) &&
                      (largest > static_cast<int>(PIXELS * min_motion_ratio));

  held_ = moving ? (held_ + 1) : 0;
  quiet_streak_ = moving ? 0 : (quiet_streak_ + 1);

  const float weight = moving ? 0.035f : 0.12f;
  const float inv_weight = 1.0f - weight;
  for (int i = 0; i < PIXELS; ++i) {
    background_[i] = inv_weight * background_[i] + weight * static_cast<float>(gray_blurred_[i]);
  }

  // Slowly adapt quiet reference background only when scene has been calm and no parcel is pending.
  if (!moving && quiet_streak_ >= 12 && parcel_candidates_.empty()) {
    for (int i = 0; i < PIXELS; ++i) {
      quiet_background_[i] =
        0.96f * quiet_background_[i] + 0.04f * static_cast<float>(gray_blurred_[i]);
    }
  }

  if (held_ >= 2) {
    std::sort(components.begin(), components.end(), [](const Component& a, const Component& b) {
      return a.area > b.area;
    });
    for (size_t i = 0; i < std::min<size_t>(8, components.size()); ++i) {
      if (components[i].area >= static_cast<int>(PIXELS * min_motion_ratio)) {
        moving_boxes.push_back(components[i].box);
      }
    }
    return true;
  }

  return false;
}

void ForegroundGate::detect_stationary_packages(
  const uint8_t* /*bgr_data*/,
  const std::vector<Detection>& active_objects,
  std::vector<Detection>& out_packages
) {
  if (frames_ <= 8 || quiet_background_.size() != PIXELS || gray_blurred_.size() != PIXELS) return;

  // Compare current blurred luminance against the pre-event quiet scene reference.
  std::array<uint32_t, 511> diff_hist{};
  for (int i = 0; i < PIXELS; ++i) {
    const int d = std::clamp(
      static_cast<int>(std::lround(static_cast<float>(gray_blurred_[i]) - quiet_background_[i])),
      -255,
      255
    );
    diff_[i] = static_cast<int16_t>(d);
    diff_hist[static_cast<size_t>(d + 255)]++;
  }
  int shift = 0;
  uint32_t acc = 0;
  constexpr uint32_t half_pixels = static_cast<uint32_t>(PIXELS / 2);
  for (int bin = 0; bin < 511; ++bin) {
    acc += diff_hist[static_cast<size_t>(bin)];
    if (acc > half_pixels) {
      shift = bin - 255;
      break;
    }
  }
  if (std::abs(shift) > 16) {
    parcel_candidates_.clear();
    return;
  }

  for (int i = 0; i < PIXELS; ++i) {
    const int ad = std::abs(static_cast<int>(diff_[i]) - shift);
    raw_mask_[i] = ad > 22 ? 255 : 0;
  }
  morphology_open_3x3(raw_mask_.data(), eroded_.data(), mask_.data());
  auto components = extract_components(mask_.data(), labels_, bfs_queue_);

  std::vector<Rect> fresh_boxes;
  for (const auto& comp : components) {
    const Rect& b = comp.box;
    const float area_ratio = static_cast<float>(b.area()) / static_cast<float>(PIXELS);
    if (area_ratio < 0.004f || area_ratio > 0.18f) continue;
    // Parcels sit in the lower 80% of camera view and have compact rectangular geometry.
    const float center_y = static_cast<float>(b.y1 + b.y2) * 0.5f / static_cast<float>(HEIGHT);
    const float aspect = static_cast<float>(b.width()) / std::max(1.0f, static_cast<float>(b.height()));
    const float fill = static_cast<float>(comp.area) / std::max(1.0f, static_cast<float>(b.area()));
    if (center_y < 0.25f || aspect < 0.35f || aspect > 2.8f || fill < 0.45f) continue;
    if (box_edge_strength(gray_raw_.data(), b) < 0.08f) continue;

    bool overlaps_actor = false;
    for (const auto& obj : active_objects) {
      if (obj.kind != "motion" && obj.kind != "package" && compute_overlap(obj.box, b) > 0.18f) {
        overlaps_actor = true;
        break;
      }
    }
    if (!overlaps_actor) fresh_boxes.push_back(b);
  }

  std::vector<bool> matched(fresh_boxes.size(), false);
  for (auto& cand : parcel_candidates_) {
    int best_idx = -1;
    float best_ov = 0.0f;
    for (size_t i = 0; i < fresh_boxes.size(); ++i) {
      if (matched[i]) continue;
      const float ov = compute_overlap(cand.box, fresh_boxes[i]);
      if (ov > best_ov) {
        best_ov = ov;
        best_idx = static_cast<int>(i);
      }
    }
    if (best_idx >= 0 && best_ov >= 0.72f) {
      matched[static_cast<size_t>(best_idx)] = true;
      cand.box = fresh_boxes[static_cast<size_t>(best_idx)];
      cand.stable_frames++;
      cand.missed_frames = 0;
    } else {
      cand.missed_frames++;
    }
  }

  parcel_candidates_.erase(
    std::remove_if(
      parcel_candidates_.begin(),
      parcel_candidates_.end(),
      [](const StationaryCandidate& c) { return c.missed_frames > 2; }
    ),
    parcel_candidates_.end()
  );

  for (size_t i = 0; i < fresh_boxes.size(); ++i) {
    if (!matched[i] && parcel_candidates_.size() < 4) {
      parcel_candidates_.push_back({.box = fresh_boxes[i], .stable_frames = 1, .missed_frames = 0});
    }
  }

  for (const auto& cand : parcel_candidates_) {
    if (cand.stable_frames >= 3) {
      const float conf = std::min(0.86f, 0.52f + 0.06f * static_cast<float>(cand.stable_frames));
      out_packages.push_back({
        .kind = "package",
        .label = "parcel",
        .confidence = conf,
        .box = cand.box,
        .stationary_frames = cand.stable_frames,
      });
    }
  }
}

} // namespace haus::vision

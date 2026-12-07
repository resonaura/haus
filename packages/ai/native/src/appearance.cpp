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

std::vector<float> extract_appearance_embedding(
  const uint8_t* bgr_data,
  int width,
  int height,
  const Rect& raw_box
) {
  std::vector<float> features(APPEARANCE_DIM, 0.0f);
  if (bgr_data == nullptr || width <= 0 || height <= 0) return features;

  const Rect box = clamp_rect(raw_box, width, height);
  const int bw = box.width();
  const int bh = box.height();
  if (bw < 4 || bh < 4) return features;

  // 2x4 spatial grid (upper head/torso/lower regions) -> 8 cells x 8 bins = 64 dimensions:
  // per cell: [mean_b, mean_g, mean_r, chroma_rg, chroma_by, luma_var, grad_h, grad_v].
  constexpr int cols = 2;
  constexpr int rows = 4;

  for (int cy = 0; cy < rows; ++cy) {
    const int y_start = box.y1 + (bh * cy) / rows;
    const int y_end = std::max(y_start + 1, box.y1 + (bh * (cy + 1)) / rows);
    for (int cx = 0; cx < cols; ++cx) {
      const int x_start = box.x1 + (bw * cx) / cols;
      const int x_end = std::max(x_start + 1, box.x1 + (bw * (cx + 1)) / cols);

      float sum_b = 0.0f;
      float sum_g = 0.0f;
      float sum_r = 0.0f;
      float sum_l = 0.0f;
      float sum_l2 = 0.0f;
      float sum_gh = 0.0f;
      float sum_gv = 0.0f;
      int count = 0;

      for (int y = y_start; y < y_end; ++y) {
        const int row_off = y * width;
        const int y_next = std::min(height - 1, y + 1) * width;
        for (int x = x_start; x < x_end; ++x) {
          const int idx = (row_off + x) * 3;
          const float b = static_cast<float>(bgr_data[idx + 0]) / 255.0f;
          const float g = static_cast<float>(bgr_data[idx + 1]) / 255.0f;
          const float r = static_cast<float>(bgr_data[idx + 2]) / 255.0f;
          const float l = 0.114f * b + 0.587f * g + 0.299f * r;
          sum_b += b;
          sum_g += g;
          sum_r += r;
          sum_l += l;
          sum_l2 += l * l;

          const int x_next = std::min(width - 1, x + 1);
          const int idx_r = (row_off + x_next) * 3;
          const int idx_d = (y_next + x) * 3;
          const float lr = (0.114f * bgr_data[idx_r] + 0.587f * bgr_data[idx_r + 1] + 0.299f * bgr_data[idx_r + 2]) / 255.0f;
          const float ld = (0.114f * bgr_data[idx_d] + 0.587f * bgr_data[idx_d + 1] + 0.299f * bgr_data[idx_d + 2]) / 255.0f;
          sum_gh += std::abs(lr - l);
          sum_gv += std::abs(ld - l);
          count++;
        }
      }

      const float inv = count > 0 ? 1.0f / static_cast<float>(count) : 0.0f;
      const float mb = sum_b * inv;
      const float mg = sum_g * inv;
      const float mr = sum_r * inv;
      const float ml = sum_l * inv;
      const float lvar = std::sqrt(std::max(0.0f, sum_l2 * inv - ml * ml));

      const size_t base = static_cast<size_t>((cy * cols + cx) * 8);
      features[base + 0] = mb;
      features[base + 1] = mg;
      features[base + 2] = mr;
      features[base + 3] = (mr - mg) + 0.5f;
      features[base + 4] = (mb - 0.5f * (mr + mg)) + 0.5f;
      features[base + 5] = lvar * 2.0f;
      features[base + 6] = sum_gh * inv * 4.0f;
      features[base + 7] = sum_gv * inv * 4.0f;
    }
  }

  float norm_sq = 0.0f;
  for (float v : features) norm_sq += v * v;
  const float norm = std::sqrt(norm_sq);
  if (norm > 1e-6f) {
    const float inv_norm = 1.0f / norm;
    for (float& v : features) v *= inv_norm;
  }
  return features;
}

float cosine_similarity(const std::vector<float>& a, const std::vector<float>& b) noexcept {
  if (a.empty() || a.size() != b.size()) return -1.0f;
  float dot = 0.0f;
  float na = 0.0f;
  float nb = 0.0f;
  for (size_t i = 0; i < a.size(); ++i) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const float denom = std::sqrt(na * nb);
  return denom > 1e-6f ? std::clamp(dot / denom, -1.0f, 1.0f) : -1.0f;
}

PersonMatch match_known_person(
  const std::vector<KnownPerson>& people,
  const std::string& model,
  const std::vector<float>& embedding,
  float min_score
) {
  PersonMatch best{};
  if (embedding.empty()) return best;

  for (const auto& person : people) {
    if (person.id.empty() || person.name.empty()) continue;
    for (const auto& sample : person.samples) {
      if (sample.model != model || sample.embedding.size() != embedding.size()) continue;
      const float score = cosine_similarity(embedding, sample.embedding);
      if (score >= min_score && score > best.score) {
        best.person_id = person.id;
        best.person_name = person.name;
        best.score = score;
        best.model = model;
      }
    }
  }
  return best;
}

} // namespace haus::vision

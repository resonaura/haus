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

namespace haus::vision {

namespace {

constexpr std::array<const char*, 80> COCO_LABELS = {
  "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat",
  "traffic_light", "fire_hydrant", "stop_sign", "parking_meter", "bench", "bird", "cat", "dog",
  "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella",
  "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard", "sports_ball", "kite",
  "baseball_bat", "baseball_glove", "skateboard", "surfboard", "tennis_racket", "bottle",
  "wine_glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
  "broccoli", "carrot", "hot_dog", "pizza", "donut", "cake", "chair", "couch", "potted_plant",
  "bed", "dining_table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard", "cell_phone",
  "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase", "scissors",
  "teddy_bear", "hair_drier", "toothbrush",
};

} // namespace

ClassMapping map_coco_class(int class_id) noexcept {
  if (class_id < 0 || class_id >= static_cast<int>(COCO_LABELS.size())) {
    return {.kind = "", .label = "", .min_score = 1.0f};
  }
  const char* label = COCO_LABELS[static_cast<size_t>(class_id)];
  if (class_id == 0) {
    return {.kind = "person", .label = label, .min_score = 0.42f};
  }
  if (class_id >= 1 && class_id <= 8) {
    return {.kind = "vehicle", .label = label, .min_score = 0.42f};
  }
  if (class_id >= 14 && class_id <= 23) {
    return {.kind = "pet", .label = label, .min_score = 0.34f};
  }
  if (class_id == 24 || class_id == 26 || class_id == 28) {
    return {.kind = "package", .label = label, .min_score = 0.38f};
  }
  return {.kind = "object", .label = label, .min_score = 0.48f};
}

std::vector<Detection> apply_nms(
  std::vector<Detection> candidates,
  float iou_threshold,
  int max_detections
) {
  std::sort(candidates.begin(), candidates.end(), [](const Detection& a, const Detection& b) {
    return a.confidence > b.confidence;
  });

  std::vector<Detection> kept;
  kept.reserve(static_cast<size_t>(std::max(1, max_detections)));

  for (auto& cand : candidates) {
    if (static_cast<int>(kept.size()) >= max_detections) break;
    bool suppressed = false;
    for (const auto& existing : kept) {
      if (existing.kind == cand.kind && compute_overlap(existing.box, cand.box) > iou_threshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push_back(std::move(cand));
  }
  return kept;
}

std::vector<Detection> decode_yolo_output(
  const float* data,
  int channels,
  int anchors,
  bool channels_first,
  int input_size,
  const VisionConfig& config
) {
  std::vector<Detection> candidates;
  if (data == nullptr || channels < 5 || anchors <= 0 || input_size <= 0) return candidates;

  const int num_classes = channels - 4;
  const float scale_x = static_cast<float>(WIDTH) / static_cast<float>(input_size);
  const float scale_y = static_cast<float>(HEIGHT) / static_cast<float>(input_size);

  auto read_val = [&](int c, int a) -> float {
    return channels_first ? data[c * anchors + a] : data[a * channels + c];
  };

  for (int a = 0; a < anchors; ++a) {
    int best_cls = -1;
    float best_score = 0.0f;
    for (int c = 0; c < num_classes; ++c) {
      const float s = read_val(4 + c, a);
      if (s > best_score) {
        best_score = s;
        best_cls = c;
      }
    }
    if (best_cls < 0 || best_score < config.min_confidence) continue;

    const ClassMapping mapped = map_coco_class(best_cls);
    if (mapped.kind[0] == '\0') continue;
    const float effective_min = std::max(config.min_confidence, mapped.min_score);
    if (best_score < effective_min || !target_enabled(config, mapped.kind)) continue;

    const float cx = read_val(0, a);
    const float cy = read_val(1, a);
    const float bw = read_val(2, a);
    const float bh = read_val(3, a);
    if (bw <= 1.0f || bh <= 1.0f) continue;

    Rect box{
      .x1 = static_cast<int>(std::lround((cx - bw * 0.5f) * scale_x)),
      .y1 = static_cast<int>(std::lround((cy - bh * 0.5f) * scale_y)),
      .x2 = static_cast<int>(std::lround((cx + bw * 0.5f) * scale_x)),
      .y2 = static_cast<int>(std::lround((cy + bh * 0.5f) * scale_y)),
    };
    box = clamp_rect(box, WIDTH, HEIGHT);
    if (box.area() < 36) continue;

    candidates.push_back({
      .kind = mapped.kind,
      .label = mapped.label,
      .confidence = std::clamp(best_score, 0.0f, 1.0f),
      .box = box,
    });
  }

  return apply_nms(std::move(candidates), 0.55f, std::max(1, config.max_detections));
}

std::vector<Detection> decode_nanodet_outputs(
  const std::vector<const float*>& cls_ptrs,
  const std::vector<const float*>& reg_ptrs,
  int num_classes,
  int input_size,
  const VisionConfig& config
) {
  std::vector<Detection> candidates;
  const size_t n_levels = cls_ptrs.size();
  if ((n_levels != 3 && n_levels != 4) || reg_ptrs.size() != n_levels || input_size <= 0) {
    return candidates;
  }
  constexpr std::array<int, 4> strides = {8, 16, 32, 64};
  constexpr int reg_max = 7;
  constexpr int bins = reg_max + 1;

  const float scale_x = static_cast<float>(WIDTH) / static_cast<float>(input_size);
  const float scale_y = static_cast<float>(HEIGHT) / static_cast<float>(input_size);

  for (size_t lvl = 0; lvl < n_levels; ++lvl) {
    const float* cls = cls_ptrs[lvl];
    const float* reg = reg_ptrs[lvl];
    if (cls == nullptr || reg == nullptr) continue;

    const int stride = strides[lvl];
    const int grid = input_size / stride;
    const int cells = grid * grid;

    for (int cell = 0; cell < cells; ++cell) {
      const float* cls_row = cls + cell * num_classes;
      int best_cls = -1;
      float best_score = 0.0f;
      for (int c = 0; c < num_classes; ++c) {
        if (cls_row[c] > best_score) {
          best_score = cls_row[c];
          best_cls = c;
        }
      }
      if (best_cls < 0 || best_score < config.min_confidence) continue;

      const ClassMapping mapped = map_coco_class(best_cls);
      if (mapped.kind[0] == '\0') continue;
      if (best_score < std::max(config.min_confidence, mapped.min_score)) continue;
      if (!target_enabled(config, mapped.kind)) continue;

      // DFL integral over 4 sides x 8 bins.
      const float* reg_row = reg + cell * 4 * bins;
      std::array<float, 4> dist{};
      for (int side = 0; side < 4; ++side) {
        const float* side_ptr = reg_row + side * bins;
        float max_v = side_ptr[0];
        for (int b = 1; b < bins; ++b) max_v = std::max(max_v, side_ptr[b]);
        float sum = 0.0f;
        float weighted = 0.0f;
        for (int b = 0; b < bins; ++b) {
          const float e = std::exp(side_ptr[b] - max_v);
          sum += e;
          weighted += e * static_cast<float>(b);
        }
        dist[static_cast<size_t>(side)] = (sum > 1e-6f ? (weighted / sum) : 0.0f) * static_cast<float>(stride);
      }

      const int gy = cell / grid;
      const int gx = cell - gy * grid;
      const float cx = static_cast<float>(gx * stride) + 0.5f * static_cast<float>(stride - 1);
      const float cy = static_cast<float>(gy * stride) + 0.5f * static_cast<float>(stride - 1);

      Rect box{
        .x1 = static_cast<int>(std::lround((cx - dist[0]) * scale_x)),
        .y1 = static_cast<int>(std::lround((cy - dist[1]) * scale_y)),
        .x2 = static_cast<int>(std::lround((cx + dist[2]) * scale_x)),
        .y2 = static_cast<int>(std::lround((cy + dist[3]) * scale_y)),
      };
      box = clamp_rect(box, WIDTH, HEIGHT);
      if (box.area() < 36) continue;

      candidates.push_back({
        .kind = mapped.kind,
        .label = mapped.label,
        .confidence = std::clamp(best_score, 0.0f, 1.0f),
        .box = box,
      });
    }
  }

  return apply_nms(std::move(candidates), 0.58f, std::max(1, config.max_detections));
}

void l2_normalize(std::vector<float>& vec) noexcept {
  float sum_sq = 0.0f;
  for (float v : vec) sum_sq += v * v;
  const float norm = std::sqrt(sum_sq);
  if (norm > 1e-6f) {
    const float inv = 1.0f / norm;
    for (float& v : vec) v *= inv;
  }
}

std::vector<FaceDetection> decode_yunet_outputs(
  const std::array<const float*, 3>& cls_ptrs,
  const std::array<const float*, 3>& obj_ptrs,
  const std::array<const float*, 3>& bbox_ptrs,
  const std::array<const float*, 3>& kps_ptrs,
  int input_size,
  float score_threshold,
  int crop_x,
  int crop_y,
  float inv_scale
) {
  std::vector<FaceDetection> faces;
  if (input_size <= 0 || inv_scale <= 0.0f) return faces;
  constexpr std::array<int, 3> strides = {8, 16, 32};

  for (size_t lvl = 0; lvl < strides.size(); ++lvl) {
    const float* cls = cls_ptrs[lvl];
    const float* obj = obj_ptrs[lvl];
    const float* bbox = bbox_ptrs[lvl];
    const float* kps = kps_ptrs[lvl];
    if (cls == nullptr || obj == nullptr || bbox == nullptr || kps == nullptr) continue;

    const int stride = strides[lvl];
    const int grid = input_size / stride;
    for (int r = 0; r < grid; ++r) {
      for (int c = 0; c < grid; ++c) {
        const size_t idx = static_cast<size_t>(r * grid + c);
        const float cs = std::clamp(cls[idx], 0.0f, 1.0f);
        const float os = std::clamp(obj[idx], 0.0f, 1.0f);
        const float score = std::sqrt(cs * os);
        if (score < score_threshold) continue;

        const float cx = (static_cast<float>(c) + bbox[idx * 4 + 0]) * static_cast<float>(stride);
        const float cy = (static_cast<float>(r) + bbox[idx * 4 + 1]) * static_cast<float>(stride);
        const float bw = std::exp(std::clamp(bbox[idx * 4 + 2], -8.0f, 8.0f)) * static_cast<float>(stride);
        const float bh = std::exp(std::clamp(bbox[idx * 4 + 3], -8.0f, 8.0f)) * static_cast<float>(stride);

        FaceDetection det{};
        det.score = score;
        det.box = {
          .x1 = crop_x + static_cast<int>(std::lround((cx - bw * 0.5f) * inv_scale)),
          .y1 = crop_y + static_cast<int>(std::lround((cy - bh * 0.5f) * inv_scale)),
          .x2 = crop_x + static_cast<int>(std::lround((cx + bw * 0.5f) * inv_scale)),
          .y2 = crop_y + static_cast<int>(std::lround((cy + bh * 0.5f) * inv_scale)),
        };
        if (det.box.width() < 6 || det.box.height() < 6) continue;
        for (int n = 0; n < 5; ++n) {
          const float lx = (kps[idx * 10 + static_cast<size_t>(2 * n)] + static_cast<float>(c)) * static_cast<float>(stride);
          const float ly = (kps[idx * 10 + static_cast<size_t>(2 * n + 1)] + static_cast<float>(r)) * static_cast<float>(stride);
          det.kps[2 * n] = static_cast<float>(crop_x) + lx * inv_scale;
          det.kps[2 * n + 1] = static_cast<float>(crop_y) + ly * inv_scale;
        }
        faces.push_back(det);
      }
    }
  }

  std::sort(faces.begin(), faces.end(), [](const FaceDetection& a, const FaceDetection& b) {
    return a.score > b.score;
  });
  std::vector<FaceDetection> kept;
  for (const auto& f : faces) {
    bool overlap = false;
    for (const auto& k : kept) {
      if (compute_overlap(k.box, f.box) > 0.35f) {
        overlap = true;
        break;
      }
    }
    if (!overlap) kept.push_back(f);
    if (kept.size() >= 8) break;
  }
  return kept;
}

void warp_aligned_face_nchw(
  const uint8_t* bgr_data,
  int width,
  int height,
  const FaceDetection& face,
  std::vector<float>& out
) {
  constexpr int dst_sz = 112;
  out.resize(static_cast<size_t>(3 * dst_sz * dst_sz));
  if (bgr_data == nullptr || width <= 0 || height <= 0) return;

  // Standard OpenCV SFace 112x112 target landmarks (right eye, left eye, nose, right/left mouth).
  constexpr float dst[5][2] = {
    {38.2946f, 51.6963f},
    {73.5318f, 51.5014f},
    {56.0252f, 71.7366f},
    {41.5493f, 92.3655f},
    {70.7299f, 92.2041f},
  };
  constexpr float dst_mx = 56.02616f;
  constexpr float dst_my = 71.90078f;

  float src_mx = 0.0f;
  float src_my = 0.0f;
  for (int i = 0; i < 5; ++i) {
    src_mx += face.kps[2 * i];
    src_my += face.kps[2 * i + 1];
  }
  src_mx *= 0.2f;
  src_my *= 0.2f;

  float denom = 0.0f;
  float num_a = 0.0f;
  float num_b = 0.0f;
  for (int i = 0; i < 5; ++i) {
    const float sx = face.kps[2 * i] - src_mx;
    const float sy = face.kps[2 * i + 1] - src_my;
    const float dx = dst[i][0] - dst_mx;
    const float dy = dst[i][1] - dst_my;
    denom += sx * sx + sy * sy;
    num_a += sx * dx + sy * dy;
    num_b += sx * dy - sy * dx;
  }
  if (denom < 1e-4f) return;

  const float a = num_a / denom;
  const float b = num_b / denom;
  const float s2 = a * a + b * b;
  if (s2 < 1e-6f) return;
  const float tx = dst_mx - (a * src_mx - b * src_my);
  const float ty = dst_my - (b * src_mx + a * src_my);
  const float inv_s2 = 1.0f / s2;

  constexpr size_t plane = static_cast<size_t>(dst_sz * dst_sz);
  for (int y = 0; y < dst_sz; ++y) {
    for (int x = 0; x < dst_sz; ++x) {
      const float ux = static_cast<float>(x) - tx;
      const float uy = static_cast<float>(y) - ty;
      const float sx = (a * ux + b * uy) * inv_s2;
      const float sy = (-b * ux + a * uy) * inv_s2;
      const size_t dst_idx = static_cast<size_t>(y * dst_sz + x);
      if (sx < 0.0f || sy < 0.0f || sx > static_cast<float>(width - 1) || sy > static_cast<float>(height - 1)) {
        out[dst_idx] = 0.0f;
        out[plane + dst_idx] = 0.0f;
        out[2 * plane + dst_idx] = 0.0f;
        continue;
      }
      const int x0 = std::clamp(static_cast<int>(std::floor(sx)), 0, width - 1);
      const int y0 = std::clamp(static_cast<int>(std::floor(sy)), 0, height - 1);
      const int x1 = std::min(width - 1, x0 + 1);
      const int y1 = std::min(height - 1, y0 + 1);
      const float fx = sx - static_cast<float>(x0);
      const float fy = sy - static_cast<float>(y0);
      const int i00 = (y0 * width + x0) * 3;
      const int i01 = (y0 * width + x1) * 3;
      const int i10 = (y1 * width + x0) * 3;
      const int i11 = (y1 * width + x1) * 3;
      // SFace expects RGB channel order (`swapRB = true` in OpenCV blobFromImage).
      for (int c = 0; c < 3; ++c) {
        const int sc = 2 - c;
        const float top = static_cast<float>(bgr_data[i00 + sc]) * (1.0f - fx) + static_cast<float>(bgr_data[i01 + sc]) * fx;
        const float bot = static_cast<float>(bgr_data[i10 + sc]) * (1.0f - fx) + static_cast<float>(bgr_data[i11 + sc]) * fx;
        out[static_cast<size_t>(c) * plane + dst_idx] = top * (1.0f - fy) + bot * fy;
      }
    }
  }
}

} // namespace haus::vision

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#include "vision.hpp"
#include <algorithm>
#include <cstring>

namespace haus::vision {

namespace {

bool has_samples_for_model(const std::vector<KnownPerson>& people, const std::string& model) {
  for (const auto& p : people) {
    for (const auto& s : p.samples) {
      if (s.model == model && !s.embedding.empty()) return true;
    }
  }
  return false;
}

} // namespace

MotionAnalyzer::MotionAnalyzer(std::string mode) {
  config_.mode = std::move(mode);
  ort_.initialize(config_);
}

MotionAnalyzer::MotionAnalyzer(VisionConfig config) : config_(std::move(config)) {
  ort_.initialize(config_);
}

void MotionAnalyzer::update_config(const VisionConfig& config) {
  const bool models_changed =
    config.object_model_path != config_.object_model_path ||
    config.face_detect_model_path != config_.face_detect_model_path ||
    config.face_rec_model_path != config_.face_rec_model_path ||
    config.ort_lib_path != config_.ort_lib_path ||
    config.threads != config_.threads ||
    config.recognize_people != config_.recognize_people;
  config_ = config;
  if (models_changed) ort_.initialize(config_);
}

const EngineCapabilities& MotionAnalyzer::capabilities() const noexcept {
  return ort_.capabilities();
}

ExtractedEmbedding MotionAnalyzer::extract_person_embedding(
  const uint8_t* bgr_data,
  int width,
  int height,
  const Rect& box
) {
  ExtractedEmbedding out{};
  if (ort_.extract_face_embedding(bgr_data, width, height, box, out)) {
    return out;
  }
  out.model = "appearance-v1";
  out.embedding = extract_appearance_embedding(bgr_data, width, height, box);
  out.face_detected = false;
  out.face_box = clamp_rect(box, width, height);
  return out;
}

std::vector<Detection> MotionAnalyzer::analyze(const uint8_t* bgr_data, bool& calibrated) {
  const uint64_t current_frame = frame_index_++;
  calibrated = is_calibrated();

  // Low-cost decoder keyframe repetition rejection.
  if (previous_frame_.size() == FRAME_SIZE &&
      std::memcmp(previous_frame_.data(), bgr_data, FRAME_SIZE) == 0) {
    return {};
  }
  if (previous_frame_.size() != FRAME_SIZE) previous_frame_.resize(FRAME_SIZE);
  std::memcpy(previous_frame_.data(), bgr_data, FRAME_SIZE);

  std::vector<Rect> moving_boxes;
  const bool has_motion = gate_.update(bgr_data, moving_boxes);
  calibrated = is_calibrated();
  if (!calibrated) return {};

  if (has_motion && !moving_boxes.empty()) {
    active_cooldown_frames_ = 4;
  } else if (active_cooldown_frames_ > 0) {
    active_cooldown_frames_--;
  }

  std::vector<Detection> raw_detections;

  // Stage 1: Neural ONNX object detection ONLY when motion is active or cooling down (Pi power saver).
  if (config_.mode == "objects" && ort_.has_object_model() &&
      (has_motion || active_cooldown_frames_ > 0 || object_tracker_.has_active_tracks())) {
    raw_detections = ort_.detect_objects(bgr_data, config_);

    // Stage 2: Specific known-person recognition ONLY on detected person boxes.
    if (config_.recognize_people && !config_.known_people.empty()) {
      const bool has_sface = has_samples_for_model(config_.known_people, "sface-v1");
      const bool has_appearance = has_samples_for_model(config_.known_people, "appearance-v1");
      for (auto& det : raw_detections) {
        if (det.kind != "person") continue;
        PersonMatch match{};
        if (has_sface && ort_.has_face_models()) {
          ExtractedEmbedding emb{};
          if (ort_.extract_face_embedding(bgr_data, WIDTH, HEIGHT, det.box, emb)) {
            match = match_known_person(config_.known_people, emb.model, emb.embedding, 0.40f);
          }
        }
        if (match.person_id.empty() && has_appearance) {
          const auto emb = extract_appearance_embedding(bgr_data, WIDTH, HEIGHT, det.box);
          match = match_known_person(config_.known_people, "appearance-v1", emb, 0.84f);
        }
        if (!match.person_id.empty()) {
          det.person_id = match.person_id;
          det.person_name = match.person_name;
          det.person_score = match.score;
        }
      }
    }
  }

  // Stage 3: Stationary dropped-package heuristic (works with or without ONNX on Pi!).
  if (config_.mode == "objects" && config_.enable_package_heuristic &&
      target_enabled(config_, "package") && (has_motion || active_cooldown_frames_ > 0)) {
    std::vector<Detection> parcels;
    gate_.detect_stationary_packages(bgr_data, raw_detections, parcels);
    for (auto& parcel : parcels) {
      bool duplicate = false;
      for (const auto& existing : raw_detections) {
        if (existing.kind == "package" && compute_overlap(existing.box, parcel.box) > 0.35f) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) raw_detections.push_back(std::move(parcel));
    }
  }

  // Stage 4: Coherent motion tracking (when motion mode, motion target enabled, or no ONNX model).
  const bool wants_motion =
    config_.mode == "motion" ||
    target_enabled(config_, "motion") ||
    (!ort_.has_object_model() && raw_detections.empty());

  if (has_motion && !moving_boxes.empty()) {
    if (tracks_.update(moving_boxes) && wants_motion) {
      // Emit motion for moving boxes not already explained by a specific object detection.
      for (size_t i = 0; i < std::min<size_t>(3, moving_boxes.size()); ++i) {
        const auto& mbox = moving_boxes[i];
        bool covered = false;
        for (const auto& obj : raw_detections) {
          if (compute_overlap(obj.box, mbox) > 0.25f) {
            covered = true;
            break;
          }
        }
        if (!covered) {
          raw_detections.push_back({
            .kind = "motion",
            .label = "motion",
            .confidence = 1.0f,
            .box = mbox,
          });
          if (config_.mode == "motion") break;
        }
      }
    }
  } else {
    tracks_.reset();
  }

  if (raw_detections.empty()) {
    (void)object_tracker_.update({}, current_frame);
    return {};
  }

  if (static_cast<int>(raw_detections.size()) > config_.max_detections) {
    std::sort(raw_detections.begin(), raw_detections.end(), [](const Detection& a, const Detection& b) {
      return a.confidence > b.confidence;
    });
    raw_detections.resize(static_cast<size_t>(config_.max_detections));
  }

  return object_tracker_.update(std::move(raw_detections), current_frame);
}

} // namespace haus::vision

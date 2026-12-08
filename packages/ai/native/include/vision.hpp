/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#pragma once

#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace haus::vision {

constexpr int WIDTH = 320;
constexpr int HEIGHT = 180;
constexpr int CHANNELS = 3;
constexpr int FRAME_SIZE = WIDTH * HEIGHT * CHANNELS;
constexpr int PIXELS = WIDTH * HEIGHT;
constexpr int APPEARANCE_DIM = 64;
constexpr int SFACE_DIM = 128;

struct Rect {
  int x1 = 0;
  int y1 = 0;
  int x2 = 0;
  int y2 = 0;

  [[nodiscard]] int width() const noexcept { return x2 - x1; }
  [[nodiscard]] int height() const noexcept { return y2 - y1; }
  [[nodiscard]] int area() const noexcept { return (x2 > x1 && y2 > y1) ? (x2 - x1) * (y2 - y1) : 0; }
};

struct NormalizedRect {
  float x1 = 0.0f;
  float y1 = 0.0f;
  float x2 = 0.0f;
  float y2 = 0.0f;
};

struct Point2D {
  float x = 0.0f;
  float y = 0.0f;
};

struct PersonSample {
  std::string model;
  std::vector<float> embedding;
};

struct KnownPerson {
  std::string id;
  std::string name;
  std::vector<PersonSample> samples;
};

struct VisionConfig {
  std::string mode = "objects";
  std::vector<std::string> targets;
  bool recognize_people = true;
  bool enable_package_heuristic = true;
  int threads = 1;
  int max_detections = 8;
  float min_confidence = 0.38f;
  std::string object_model_path;
  std::string face_detect_model_path;
  std::string face_rec_model_path;
  std::string ort_lib_path;
  std::vector<KnownPerson> known_people;
};

struct EngineCapabilities {
  bool ort_available = false;
  bool object_model_loaded = false;
  bool face_detect_loaded = false;
  bool face_rec_loaded = false;
  std::string object_backend = "heuristic";
  std::string person_backend = "appearance";
};

struct Detection {
  std::string kind{};
  std::string label{};
  float confidence = 1.0f;
  Rect box{};
  int track_id = 0;
  uint64_t frame_index = 0;
  std::string person_id{};
  std::string person_name{};
  float person_score = 0.0f;
  int stationary_frames = 0;
};

struct PersonMatch {
  std::string person_id;
  std::string person_name;
  float score = 0.0f;
  std::string model;
};

struct ExtractedEmbedding {
  std::string model;
  std::vector<float> embedding;
  bool face_detected = false;
  Rect face_box{};
};

struct FaceDetection {
  Rect box{};
  float score = 0.0f;
  float kps[10]{};
};

[[nodiscard]] float compute_overlap(const Rect& a, const Rect& b) noexcept;
[[nodiscard]] NormalizedRect normalize_rect(const Rect& box, int width = WIDTH, int height = HEIGHT) noexcept;
[[nodiscard]] Rect clamp_rect(const Rect& box, int width = WIDTH, int height = HEIGHT) noexcept;
[[nodiscard]] bool target_enabled(const VisionConfig& config, const std::string& kind) noexcept;

// Fast pure-C++ visual descriptor & cosine matcher (Raspberry Pi friendly, < 0.4ms).
[[nodiscard]] std::vector<float> extract_appearance_embedding(
  const uint8_t* bgr_data,
  int width,
  int height,
  const Rect& box
);
[[nodiscard]] float cosine_similarity(const std::vector<float>& a, const std::vector<float>& b) noexcept;
[[nodiscard]] PersonMatch match_known_person(
  const std::vector<KnownPerson>& people,
  const std::string& model,
  const std::vector<float>& embedding,
  float min_score
);

// Pure ONNX tensor post-processing & COCO mapping (always compiled & unit-tested).
struct ClassMapping {
  const char* kind;
  const char* label;
  float min_score;
};

[[nodiscard]] ClassMapping map_coco_class(int class_id) noexcept;
[[nodiscard]] std::vector<Detection> apply_nms(
  std::vector<Detection> candidates,
  float iou_threshold,
  int max_detections
);
[[nodiscard]] std::vector<Detection> decode_yolo_output(
  const float* data,
  int channels,
  int anchors,
  bool channels_first,
  int input_size,
  const VisionConfig& config
);
[[nodiscard]] std::vector<Detection> decode_nanodet_outputs(
  const std::vector<const float*>& cls_ptrs,
  const std::vector<const float*>& reg_ptrs,
  int num_classes,
  int input_size,
  const VisionConfig& config
);
[[nodiscard]] std::vector<FaceDetection> decode_yunet_outputs(
  const std::array<const float*, 3>& cls_ptrs,
  const std::array<const float*, 3>& obj_ptrs,
  const std::array<const float*, 3>& bbox_ptrs,
  const std::array<const float*, 3>& kps_ptrs,
  int input_size,
  float score_threshold,
  int crop_x,
  int crop_y,
  float inv_scale
);
void warp_aligned_face_nchw(
  const uint8_t* bgr_data,
  int width,
  int height,
  const FaceDetection& face,
  std::vector<float>& out
);
void l2_normalize(std::vector<float>& vec) noexcept;

// Minimal JSON config parser & escaped JSON serializer.
[[nodiscard]] bool load_vision_config_file(const std::string& path, VisionConfig& out);
[[nodiscard]] bool parse_vision_config_json(const std::string& json, VisionConfig& out);
[[nodiscard]] std::string json_escape(const std::string& value);
[[nodiscard]] std::string format_capabilities_json(const EngineCapabilities& caps);
[[nodiscard]] std::string format_detections_frame_json(
  uint64_t frame_index,
  bool calibrated,
  int processing_ms,
  const std::vector<Detection>& detections
);

class MovementTracks {
public:
  MovementTracks() = default;

  [[nodiscard]] bool update(const std::vector<Rect>& boxes);
  void reset() noexcept { tracks_.clear(); }

private:
  struct Track {
    Rect box;
    std::vector<Point2D> points;
  };

  std::vector<Track> tracks_;
};

class ObjectTracker {
public:
  ObjectTracker() = default;

  // Assigns stable track IDs, preserves recognized person identity across short occlusions,
  // and tracks stationary frames per object.
  std::vector<Detection> update(std::vector<Detection> detections, uint64_t frame_index);
  [[nodiscard]] bool has_active_tracks() const noexcept { return !tracks_.empty(); }
  void reset() noexcept { tracks_.clear(); }

private:
  struct TrackState {
    int id = 0;
    std::string kind;
    std::string label;
    Rect box{};
    float best_confidence = 0.0f;
    std::string person_id;
    std::string person_name;
    float person_score = 0.0f;
    int stationary_frames = 0;
    int missed_frames = 0;
    int seen_frames = 0;
  };

  int next_id_ = 1;
  std::vector<TrackState> tracks_;
};

class ForegroundGate {
public:
  ForegroundGate();

  // Ingests a raw 320x180 BGR24 frame. Returns true if foreground motion is present.
  bool update(const uint8_t* bgr_data, std::vector<Rect>& moving_boxes);
  // Detects newly dropped compact stationary parcels relative to quiet scene background.
  void detect_stationary_packages(
    const uint8_t* bgr_data,
    const std::vector<Detection>& active_objects,
    std::vector<Detection>& out_packages
  );
  [[nodiscard]] int frame_count() const noexcept { return frames_; }
  void reset() noexcept;

private:
  std::vector<uint8_t> gray_raw_;
  std::vector<uint16_t> blur_temp_;
  std::vector<uint8_t> gray_blurred_;
  std::vector<float> background_;
  std::vector<float> quiet_background_;
  std::vector<int16_t> diff_;
  std::vector<uint8_t> abs_diff_;
  std::vector<uint8_t> raw_mask_;
  std::vector<uint8_t> eroded_;
  std::vector<uint8_t> mask_;
  std::vector<int> labels_;
  std::vector<int> bfs_queue_;

  struct StationaryCandidate {
    Rect box{};
    int stable_frames = 0;
    int missed_frames = 0;
  };
  std::vector<StationaryCandidate> parcel_candidates_;

  int frames_ = 0;
  int held_ = 0;
  int quiet_streak_ = 0;
  int fast_skip_counter_ = 0;
};

// Optional dynamic ONNX Runtime engine (loaded via dlopen, zero compile-time dependency).
class OrtVisionEngine {
public:
  OrtVisionEngine();
  ~OrtVisionEngine();

  OrtVisionEngine(const OrtVisionEngine&) = delete;
  OrtVisionEngine& operator=(const OrtVisionEngine&) = delete;

  void initialize(const VisionConfig& config);
  [[nodiscard]] const EngineCapabilities& capabilities() const noexcept { return caps_; }
  [[nodiscard]] bool has_object_model() const noexcept { return caps_.object_model_loaded; }
  [[nodiscard]] bool has_face_models() const noexcept {
    return caps_.face_detect_loaded && caps_.face_rec_loaded;
  }

  // Runs NanoDet or YOLO ONNX object detection on a 320x180 BGR24 frame.
  std::vector<Detection> detect_objects(const uint8_t* bgr_data, const VisionConfig& config);

  // Extracts face embedding (SFace 128-D) inside a person crop when face models are loaded.
  bool extract_face_embedding(
    const uint8_t* bgr_data,
    int width,
    int height,
    const Rect& person_box,
    ExtractedEmbedding& out
  );

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
  EngineCapabilities caps_;
};

class MotionAnalyzer {
public:
  explicit MotionAnalyzer(std::string mode = "motion");
  explicit MotionAnalyzer(VisionConfig config);

  std::vector<Detection> analyze(const uint8_t* bgr_data, bool& calibrated);
  void update_config(const VisionConfig& config);
  [[nodiscard]] ExtractedEmbedding extract_person_embedding(
    const uint8_t* bgr_data,
    int width,
    int height,
    const Rect& box
  );
  [[nodiscard]] const EngineCapabilities& capabilities() const noexcept;
  [[nodiscard]] bool is_calibrated() const noexcept { return gate_.frame_count() > 4; }
  [[nodiscard]] uint64_t frame_index() const noexcept { return frame_index_; }

private:
  VisionConfig config_;
  ForegroundGate gate_;
  MovementTracks tracks_;
  ObjectTracker object_tracker_;
  OrtVisionEngine ort_;
  std::vector<uint8_t> previous_frame_;
  uint64_t frame_index_ = 0;
  int active_cooldown_frames_ = 0;
};

} // namespace haus::vision

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#include "vision.hpp"
#include <algorithm>
#include <cassert>
#include <chrono>
#include <cmath>
#include <iostream>
#include <random>
#include <vector>

namespace {

using namespace haus::vision;

void draw_rect(
  std::vector<uint8_t>& frame,
  int x1,
  int y1,
  int x2,
  int y2,
  uint8_t b,
  uint8_t g,
  uint8_t r
) {
  for (int y = std::max(0, y1); y < std::min(HEIGHT, y2); ++y) {
    for (int x = std::max(0, x1); x < std::min(WIDTH, x2); ++x) {
      const int p = (y * WIDTH + x) * 3;
      frame[static_cast<size_t>(p + 0)] = b;
      frame[static_cast<size_t>(p + 1)] = g;
      frame[static_cast<size_t>(p + 2)] = r;
    }
  }
}

void test_calibration_warmup() {
  MotionAnalyzer analyzer("motion");
  std::vector<uint8_t> frame(FRAME_SIZE, 35);

  std::vector<bool> calibration_history;
  for (int i = 0; i < 5; ++i) {
    frame[0] = static_cast<uint8_t>(35 + i);
    bool calibrated = false;
    const auto detections = analyzer.analyze(frame.data(), calibrated);
    calibration_history.push_back(calibrated);
    assert(detections.empty());
  }

  assert(!calibration_history[0]);
  assert(!calibration_history[1]);
  assert(!calibration_history[2]);
  assert(!calibration_history[3]);
  assert(calibration_history[4]);
  std::cout << "PASS: test_calibration_warmup\n";
}

void test_noise_and_exposure_changes_do_not_trigger() {
  ForegroundGate gate;
  std::mt19937 rng(12);
  std::normal_distribution<float> dist(0.0f, 2.0f);

  std::vector<Rect> boxes;
  for (int i = 0; i < 30; ++i) {
    const float level = (i < 15) ? 40.0f : 100.0f;
    std::vector<uint8_t> frame(FRAME_SIZE);
    for (int p = 0; p < PIXELS; ++p) {
      const float val = std::clamp(level + dist(rng), 0.0f, 255.0f);
      const auto b = static_cast<uint8_t>(val);
      frame[static_cast<size_t>(p * 3 + 0)] = b;
      frame[static_cast<size_t>(p * 3 + 1)] = b;
      frame[static_cast<size_t>(p * 3 + 2)] = b;
    }
    const bool moving = gate.update(frame.data(), boxes);
    assert(!moving);
  }
  std::cout << "PASS: test_noise_and_exposure_changes_do_not_trigger\n";
}

void test_persistent_local_motion_is_detected() {
  MotionAnalyzer analyzer("motion");
  std::vector<uint8_t> background(FRAME_SIZE, 35);

  for (int i = 0; i < 6; ++i) {
    background[0] = static_cast<uint8_t>(35 + (i % 2));
    bool calibrated = false;
    const auto detections = analyzer.analyze(background.data(), calibrated);
    assert(detections.empty());
  }

  bool detected_motion = false;
  int seen_track_id = 0;
  for (int step = 0; step < 8; ++step) {
    std::vector<uint8_t> frame = background;
    draw_rect(frame, 30 + step * 8, 50, 65 + step * 8, 95, 200, 200, 200);
    bool calibrated = false;
    const auto detections = analyzer.analyze(frame.data(), calibrated);
    for (const auto& det : detections) {
      if (det.kind == "motion") {
        detected_motion = true;
        assert(det.track_id > 0);
        if (seen_track_id == 0) seen_track_id = det.track_id;
      }
    }
  }

  assert(detected_motion);
  assert(seen_track_id > 0);
  std::cout << "PASS: test_persistent_local_motion_is_detected\n";
}

void test_swaying_blob_does_not_become_sustained_travel() {
  MovementTracks tracks;
  for (int i = 0; i < 40; ++i) {
    const int x = 90 + ((i % 2 == 0) ? 3 : -3);
    std::vector<Rect> boxes;
    boxes.push_back(Rect{.x1 = x, .y1 = 40, .x2 = x + 25, .y2 = 65});
    const bool detected = tracks.update(boxes);
    assert(!detected);
  }
  std::cout << "PASS: test_swaying_blob_does_not_become_sustained_travel\n";
}

void test_coherent_small_object_travel_survives_sway_filter() {
  MovementTracks tracks;
  bool detected = false;
  for (int i = 0; i < 8; ++i) {
    const int x = 30 + i * 8;
    std::vector<Rect> boxes;
    boxes.push_back(Rect{.x1 = x, .y1 = 60, .x2 = x + 25, .y2 = 85});
    if (tracks.update(boxes)) {
      detected = true;
    }
  }
  assert(detected);
  std::cout << "PASS: test_coherent_small_object_travel_survives_sway_filter\n";
}

void test_coco_mapping_and_yolo_nanodet_decoding() {
  assert(std::string(map_coco_class(0).kind) == "person");
  assert(std::string(map_coco_class(2).kind) == "vehicle");
  assert(std::string(map_coco_class(2).label) == "car");
  assert(std::string(map_coco_class(16).kind) == "pet");
  assert(std::string(map_coco_class(16).label) == "dog");
  assert(std::string(map_coco_class(28).kind) == "package");
  assert(std::string(map_coco_class(28).label) == "suitcase");

  VisionConfig cfg;
  cfg.mode = "objects";
  cfg.targets = {"person", "pet", "vehicle", "package"};
  cfg.min_confidence = 0.35f;

  // Synthetic YOLOv8 output tensor: [channels=84, anchors=4], input_size=320.
  constexpr int channels = 84;
  constexpr int anchors = 4;
  std::vector<float> yolo(static_cast<size_t>(channels * anchors), 0.0f);
  auto set_anchor = [&](int a, float cx, float cy, float bw, float bh, int cls, float score) {
    yolo[0 * anchors + a] = cx;
    yolo[1 * anchors + a] = cy;
    yolo[2 * anchors + a] = bw;
    yolo[3 * anchors + a] = bh;
    yolo[(4 + cls) * anchors + a] = score;
  };
  set_anchor(0, 160.0f, 160.0f, 60.0f, 120.0f, 0, 0.91f);   // person
  set_anchor(1, 162.0f, 161.0f, 58.0f, 118.0f, 0, 0.70f);   // overlapping duplicate person (NMS)
  set_anchor(2, 80.0f, 220.0f, 48.0f, 40.0f, 16, 0.82f);    // dog -> pet
  set_anchor(3, 250.0f, 240.0f, 40.0f, 40.0f, 28, 0.77f);   // suitcase -> package

  const auto dets = decode_yolo_output(yolo.data(), channels, anchors, true, 320, cfg);
  assert(dets.size() == 3);
  assert(dets[0].kind == "person" && dets[0].label == "person");
  assert(dets[1].kind == "pet" && dets[1].label == "dog");
  assert(dets[2].kind == "package" && dets[2].label == "suitcase");

  // Synthetic NanoDet output: 4 strides {8,16,32,64} on 64x64 input -> grids {8,4,2,1}.
  std::vector<float> cls0(64 * 80, 0.0f), reg0(64 * 32, 0.0f);
  std::vector<float> cls1(16 * 80, 0.0f), reg1(16 * 32, 0.0f);
  std::vector<float> cls2(4 * 80, 0.0f), reg2(4 * 32, 0.0f);
  std::vector<float> cls3(1 * 80, 0.0f), reg3(1 * 32, 0.0f);
  cls2[0 * 80 + 2] = 0.88f; // car on stride 32, cell (0,0)
  for (int side = 0; side < 4; ++side) reg2[side * 8 + 1] = 8.0f; // peak at bin 1 -> dist=32px

  const auto nd = decode_nanodet_outputs(
    {cls0.data(), cls1.data(), cls2.data(), cls3.data()},
    {reg0.data(), reg1.data(), reg2.data(), reg3.data()},
    80,
    64,
    cfg
  );
  assert(nd.size() == 1);
  assert(nd[0].kind == "vehicle");
  assert(nd[0].label == "car");

  // Also test 3-stride NanoDet-2022nov format (6 outputs on strides {8,16,32}) + YuNet decoding + face align.
  std::vector<float> nd3_cls0(64 * 80, 0.0f), nd3_reg0(64 * 32, 0.0f);
  std::vector<float> nd3_cls1(16 * 80, 0.0f), nd3_reg1(16 * 32, 0.0f);
  std::vector<float> nd3_cls2(4 * 80, 0.0f), nd3_reg2(4 * 32, 0.0f);
  nd3_cls1[5 * 80 + 0] = 0.90f; // person at stride 16
  for (int side = 0; side < 4; ++side) nd3_reg1[5 * 32 + side * 8 + 2] = 6.0f;
  const auto nd3 = decode_nanodet_outputs(
    {nd3_cls0.data(), nd3_cls1.data(), nd3_cls2.data()},
    {nd3_reg0.data(), nd3_reg1.data(), nd3_reg2.data()},
    80,
    64,
    cfg
  );
  assert(nd3.size() == 1 && nd3[0].kind == "person");

  // Synthetic YuNet 64x64 test (grids {8,4,2}).
  std::vector<float> y_cls0(64, 0.0f), y_obj0(64, 0.0f), y_box0(64 * 4, 0.0f), y_kps0(64 * 10, 0.0f);
  std::vector<float> y_cls1(16, 0.0f), y_obj1(16, 0.0f), y_box1(16 * 4, 0.0f), y_kps1(16 * 10, 0.0f);
  std::vector<float> y_cls2(4, 0.0f), y_obj2(4, 0.0f), y_box2(4 * 4, 0.0f), y_kps2(4 * 10, 0.0f);
  y_cls1[5] = 0.95f;
  y_obj1[5] = 0.92f;
  y_box1[5 * 4 + 2] = 0.5f;
  y_box1[5 * 4 + 3] = 0.6f;
  const auto faces = decode_yunet_outputs(
    {y_cls0.data(), y_cls1.data(), y_cls2.data()},
    {y_obj0.data(), y_obj1.data(), y_obj2.data()},
    {y_box0.data(), y_box1.data(), y_box2.data()},
    {y_kps0.data(), y_kps1.data(), y_kps2.data()},
    64, 0.5f, 10, 20, 1.0f
  );
  assert(faces.size() == 1);
  assert(faces[0].box.width() > 10 && faces[0].box.height() > 10);

  std::vector<float> aligned;
  std::vector<uint8_t> face_img(WIDTH * HEIGHT * 3, 120);
  warp_aligned_face_nchw(face_img.data(), WIDTH, HEIGHT, faces[0], aligned);
  assert(aligned.size() == 3 * 112 * 112);

  std::cout << "PASS: test_coco_mapping_and_yolo_nanodet_decoding\n";
}

void test_object_tracker_and_person_identity_latch() {
  ObjectTracker tracker;

  auto f1 = tracker.update(
    {{
      .kind = "person",
      .label = "person",
      .confidence = 0.85f,
      .box = {.x1 = 40, .y1 = 30, .x2 = 90, .y2 = 150},
      .person_id = "person-anna",
      .person_name = "Анна",
      .person_score = 0.72f,
    }},
    10
  );
  assert(f1.size() == 1);
  const int tid = f1[0].track_id;
  assert(tid == 1);
  assert(f1[0].person_name == "Анна");

  // One frame occlusion
  auto f_empty = tracker.update({}, 11);
  assert(f_empty.empty());
  assert(tracker.has_active_tracks());

  // Reappears slightly moved without face match on this frame -> retains trackId AND Anna's identity!
  auto f2 = tracker.update(
    {{
      .kind = "person",
      .label = "person",
      .confidence = 0.80f,
      .box = {.x1 = 48, .y1 = 32, .x2 = 98, .y2 = 152},
    }},
    12
  );
  assert(f2.size() == 1);
  assert(f2[0].track_id == tid);
  assert(f2[0].frame_index == 12);
  assert(f2[0].person_id == "person-anna");
  assert(f2[0].person_name == "Анна");
  std::cout << "PASS: test_object_tracker_and_person_identity_latch\n";
}

void test_stationary_package_drop_detection() {
  VisionConfig cfg;
  cfg.mode = "objects";
  cfg.targets = {"person", "package"};
  cfg.enable_package_heuristic = true;
  MotionAnalyzer analyzer(cfg);

  std::vector<uint8_t> bg(FRAME_SIZE, 45);
  for (int i = 0; i < 10; ++i) {
    bg[0] = static_cast<uint8_t>(45 + (i % 2));
    bool cal = false;
    (void)analyzer.analyze(bg.data(), cal);
  }

  // Drop a distinct crisp cardboard box in the lower center of the scene and hold it stationary.
  bool detected_package = false;
  for (int i = 0; i < 6; ++i) {
    std::vector<uint8_t> frame = bg;
    frame[0] = static_cast<uint8_t>(45 + (i % 3));
    draw_rect(frame, 130, 115, 175, 155, 130, 170, 210);
    // Add parcel tape line for crisp edge contrast
    draw_rect(frame, 150, 115, 155, 155, 240, 240, 240);
    bool cal = false;
    const auto dets = analyzer.analyze(frame.data(), cal);
    for (const auto& d : dets) {
      if (d.kind == "package") {
        detected_package = true;
        assert(d.box.x1 >= 120 && d.box.x2 <= 185);
        assert(d.box.y1 >= 105 && d.box.y2 <= 165);
      }
    }
  }
  assert(detected_package);
  std::cout << "PASS: test_stationary_package_drop_detection\n";
}

void test_appearance_embedding_and_config_json() {
  std::vector<uint8_t> frame_a(FRAME_SIZE, 30);
  draw_rect(frame_a, 100, 20, 160, 75, 180, 195, 220);  // head/upper
  draw_rect(frame_a, 100, 75, 160, 150, 20, 40, 210);   // red jacket

  std::vector<uint8_t> frame_b(FRAME_SIZE, 30);
  draw_rect(frame_b, 100, 20, 160, 75, 60, 60, 60);
  draw_rect(frame_b, 100, 75, 160, 150, 210, 190, 20);  // blue jacket

  const Rect pbox{.x1 = 100, .y1 = 20, .x2 = 160, .y2 = 150};
  const auto emb_a = extract_appearance_embedding(frame_a.data(), WIDTH, HEIGHT, pbox);
  const auto emb_b = extract_appearance_embedding(frame_b.data(), WIDTH, HEIGHT, pbox);
  assert(emb_a.size() == APPEARANCE_DIM);
  assert(cosine_similarity(emb_a, emb_a) > 0.99f);
  assert(cosine_similarity(emb_a, emb_b) < 0.85f);

  std::vector<KnownPerson> people = {{
    .id = "p-1",
    .name = "Анна",
    .samples = {{.model = "appearance-v1", .embedding = emb_a}},
  }};
  const auto m1 = match_known_person(people, "appearance-v1", emb_a, 0.85f);
  assert(m1.person_id == "p-1" && m1.person_name == "Анна");
  const auto m2 = match_known_person(people, "appearance-v1", emb_b, 0.85f);
  assert(m2.person_id.empty());

  VisionConfig parsed;
  const std::string cfg_json =
    "{\"mode\":\"objects\",\"targets\":[\"person\",\"pet\",\"vehicle\",\"package\"],"
    "\"recognizePeople\":true,\"threads\":1,\"minConfidence\":0.4,"
    "\"knownPeople\":[{\"id\":\"p-1\",\"name\":\"Анна\",\"samples\":[{\"model\":\"appearance-v1\",\"embedding\":[0.5,0.5]}]}]}";
  assert(parse_vision_config_json(cfg_json, parsed));
  assert(parsed.targets.size() == 4);
  assert(parsed.known_people.size() == 1);
  assert(parsed.known_people[0].name == "Анна");
  assert(parsed.known_people[0].samples[0].embedding.size() == 2);

  const std::string emitted = format_detections_frame_json(
    42,
    true,
    3,
    {{
      .kind = "person",
      .label = "person",
      .confidence = 0.88f,
      .box = pbox,
      .track_id = 7,
      .frame_index = 42,
      .person_id = "p-1",
      .person_name = "Анна",
      .person_score = 0.96f,
    }}
  );
  assert(emitted.find("\"frameIndex\":42") != std::string::npos);
  assert(emitted.find("\"trackId\":7") != std::string::npos);
  assert(emitted.find("\"personName\":\"Анна\"") != std::string::npos);
  assert(emitted.find("\"normalizedBox\":[") != std::string::npos);
  std::cout << "PASS: test_appearance_embedding_and_config_json\n";
}

void test_pi_optimized_foreground_throughput() {
  ForegroundGate gate;
  std::vector<uint8_t> quiet(FRAME_SIZE, 64);
  std::vector<Rect> boxes;
  const auto t0 = std::chrono::steady_clock::now();
  for (int i = 0; i < 60; ++i) {
    quiet[0] = static_cast<uint8_t>(64 + (i % 2));
    (void)gate.update(quiet.data(), boxes);
  }
  const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
    std::chrono::steady_clock::now() - t0
  ).count();
  std::cout << "PASS: test_pi_optimized_foreground_throughput (60 quiet frames in " << ms << "ms)\n";
  assert(ms < 500);
}

} // namespace

int main() {
  std::cout << "Running Haus C++23 native vision test suite...\n";
  test_calibration_warmup();
  test_noise_and_exposure_changes_do_not_trigger();
  test_persistent_local_motion_is_detected();
  test_swaying_blob_does_not_become_sustained_travel();
  test_coherent_small_object_travel_survives_sway_filter();
  test_coco_mapping_and_yolo_nanodet_decoding();
  test_object_tracker_and_person_identity_latch();
  test_stationary_package_drop_detection();
  test_appearance_embedding_and_config_json();
  test_pi_optimized_foreground_throughput();
  std::cout << "All 10 native vision test suites passed successfully!\n";
  return 0;
}

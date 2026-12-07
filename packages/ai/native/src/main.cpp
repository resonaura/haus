/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#include "vision.hpp"
#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#endif

namespace {

bool parse_box_arg(const std::string& raw, haus::vision::Rect& out) {
  std::stringstream ss(raw);
  std::string part;
  int vals[4] = {0, 0, 0, 0};
  for (int i = 0; i < 4; ++i) {
    if (!std::getline(ss, part, ',')) return false;
    vals[i] = std::atoi(part.c_str());
  }
  out = {.x1 = vals[0], .y1 = vals[1], .x2 = vals[2], .y2 = vals[3]};
  return out.x2 > out.x1 && out.y2 > out.y1;
}

} // namespace

int main(int argc, char* argv[]) {
#if defined(_WIN32)
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif

  std::ios_base::sync_with_stdio(false);
  std::cin.tie(nullptr);

  haus::vision::VisionConfig config;
  config.mode = "motion";
  std::string config_path;
  bool extract_mode = false;
  int extract_width = haus::vision::WIDTH;
  int extract_height = haus::vision::HEIGHT;
  haus::vision::Rect extract_box{.x1 = 0, .y1 = 0, .x2 = haus::vision::WIDTH, .y2 = haus::vision::HEIGHT};
  bool has_custom_box = false;

  for (int i = 1; i < argc; ++i) {
    const std::string arg = argv[i] != nullptr ? argv[i] : "";
    if (arg == "--config" && i + 1 < argc) {
      config_path = argv[++i];
    } else if (arg == "--extract-embedding") {
      extract_mode = true;
    } else if (arg == "--width" && i + 1 < argc) {
      extract_width = std::clamp(std::atoi(argv[++i]), 16, 4096);
    } else if (arg == "--height" && i + 1 < argc) {
      extract_height = std::clamp(std::atoi(argv[++i]), 16, 4096);
    } else if (arg == "--box" && i + 1 < argc) {
      has_custom_box = parse_box_arg(argv[++i], extract_box);
    } else if (!arg.empty() && arg[0] != '-') {
      config.mode = arg;
    }
  }

  if (config_path.empty()) {
    if (const char* env_cfg = std::getenv("HAUS_VISION_CONFIG"); env_cfg != nullptr && env_cfg[0] != '\0') {
      config_path = env_cfg;
    }
  }

  if (!config_path.empty()) {
    (void)haus::vision::load_vision_config_file(config_path, config);
  }

  haus::vision::MotionAnalyzer analyzer(config);

  if (extract_mode) {
    if (!has_custom_box) {
      extract_box = {.x1 = 0, .y1 = 0, .x2 = extract_width, .y2 = extract_height};
    }
    const size_t expected_bytes = static_cast<size_t>(extract_width) * static_cast<size_t>(extract_height) * 3u;
    std::vector<uint8_t> frame(expected_bytes);
    if (!std::cin.read(reinterpret_cast<char*>(frame.data()), static_cast<std::streamsize>(expected_bytes))) {
      std::cout << "{\"error\":\"incomplete_frame\"}\n" << std::flush;
      return 1;
    }
    const auto emb = analyzer.extract_person_embedding(frame.data(), extract_width, extract_height, extract_box);
    std::ostringstream out;
    out << std::fixed << std::setprecision(5);
    out << "{\"model\":\"" << haus::vision::json_escape(emb.model)
        << "\",\"dimensions\":" << emb.embedding.size()
        << ",\"faceDetected\":" << (emb.face_detected ? "true" : "false")
        << ",\"faceBox\":[" << emb.face_box.x1 << "," << emb.face_box.y1 << ","
        << emb.face_box.x2 << "," << emb.face_box.y2 << "],\"embedding\":[";
    for (size_t i = 0; i < emb.embedding.size(); ++i) {
      if (i > 0) out << ",";
      out << emb.embedding[i];
    }
    out << "]}\n";
    std::cout << out.str() << std::flush;
    return 0;
  }

  // Ready handshake signal with honest engine capability advertisement.
  std::cout << "{\"type\":\"ready\",\"capabilities\":"
            << haus::vision::format_capabilities_json(analyzer.capabilities())
            << "}\n"
            << std::flush;

  std::filesystem::file_time_type last_config_mtime{};
  bool has_mtime = false;
  if (!config_path.empty()) {
    std::error_code ec;
    last_config_mtime = std::filesystem::last_write_time(config_path, ec);
    has_mtime = !ec;
  }
  auto last_reload_check = std::chrono::steady_clock::now();

  std::vector<uint8_t> buffer(haus::vision::FRAME_SIZE);
  while (std::cin.read(reinterpret_cast<char*>(buffer.data()), haus::vision::FRAME_SIZE)) {
    const auto start = std::chrono::steady_clock::now();

    // Hot-reload known people / target config changes at most every 4 seconds (1 stat syscall).
    if (!config_path.empty() && (start - last_reload_check) >= std::chrono::seconds(4)) {
      last_reload_check = start;
      std::error_code ec;
      const auto current_mtime = std::filesystem::last_write_time(config_path, ec);
      if (!ec && (!has_mtime || current_mtime != last_config_mtime)) {
        haus::vision::VisionConfig reloaded = config;
        if (haus::vision::load_vision_config_file(config_path, reloaded)) {
          config = std::move(reloaded);
          analyzer.update_config(config);
          last_config_mtime = current_mtime;
          has_mtime = true;
        }
      }
    }

    bool calibrated = false;
    const uint64_t fidx = analyzer.frame_index();
    const auto detections = analyzer.analyze(buffer.data(), calibrated);

    const auto elapsed = std::chrono::steady_clock::now() - start;
    const int processing_ms = static_cast<int>(
      std::chrono::duration_cast<std::chrono::milliseconds>(elapsed).count()
    );

    std::cout << haus::vision::format_detections_frame_json(fidx, calibrated, processing_ms, detections)
              << "\n"
              << std::flush;
  }

  return 0;
}

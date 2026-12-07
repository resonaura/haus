/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#include "vision.hpp"
#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <iomanip>
#include <sstream>

namespace haus::vision {

namespace {

class JsonReader {
public:
  explicit JsonReader(const std::string& src) : src_(src) {}

  void skip_ws() noexcept {
    while (pos_ < src_.size() && std::isspace(static_cast<unsigned char>(src_[pos_]))) pos_++;
  }

  bool consume(char expected) noexcept {
    skip_ws();
    if (pos_ < src_.size() && src_[pos_] == expected) {
      pos_++;
      return true;
    }
    return false;
  }

  char peek() noexcept {
    skip_ws();
    return pos_ < src_.size() ? src_[pos_] : '\0';
  }

  bool read_string(std::string& out) {
    skip_ws();
    if (pos_ >= src_.size() || src_[pos_] != '"') return false;
    pos_++;
    out.clear();
    while (pos_ < src_.size()) {
      const char ch = src_[pos_++];
      if (ch == '"') return true;
      if (ch == '\\') {
        if (pos_ >= src_.size()) return false;
        const char esc = src_[pos_++];
        switch (esc) {
          case '"': out.push_back('"'); break;
          case '\\': out.push_back('\\'); break;
          case '/': out.push_back('/'); break;
          case 'b': out.push_back('\b'); break;
          case 'f': out.push_back('\f'); break;
          case 'n': out.push_back('\n'); break;
          case 'r': out.push_back('\r'); break;
          case 't': out.push_back('\t'); break;
          case 'u': {
            if (pos_ + 4 > src_.size()) return false;
            unsigned code = 0;
            for (int i = 0; i < 4; ++i) {
              const char h = src_[pos_++];
              code <<= 4;
              if (h >= '0' && h <= '9') code |= static_cast<unsigned>(h - '0');
              else if (h >= 'a' && h <= 'f') code |= static_cast<unsigned>(h - 'a' + 10);
              else if (h >= 'A' && h <= 'F') code |= static_cast<unsigned>(h - 'A' + 10);
              else return false;
            }
            if (code < 0x80) {
              out.push_back(static_cast<char>(code));
            } else if (code < 0x800) {
              out.push_back(static_cast<char>(0xC0 | (code >> 6)));
              out.push_back(static_cast<char>(0x80 | (code & 0x3F)));
            } else {
              out.push_back(static_cast<char>(0xE0 | (code >> 12)));
              out.push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3F)));
              out.push_back(static_cast<char>(0x80 | (code & 0x3F)));
            }
            break;
          }
          default: return false;
        }
      } else {
        out.push_back(ch);
      }
    }
    return false;
  }

  bool read_bool(bool& out) {
    skip_ws();
    if (src_.compare(pos_, 4, "true") == 0) {
      pos_ += 4;
      out = true;
      return true;
    }
    if (src_.compare(pos_, 5, "false") == 0) {
      pos_ += 5;
      out = false;
      return true;
    }
    return false;
  }

  bool read_number(double& out) {
    skip_ws();
    if (pos_ >= src_.size()) return false;
    const char* start = src_.c_str() + pos_;
    char* end = nullptr;
    const double val = std::strtod(start, &end);
    if (end == start || !std::isfinite(val)) return false;
    pos_ = static_cast<size_t>(end - src_.c_str());
    out = val;
    return true;
  }

  bool skip_value(int depth = 0) {
    if (depth > 16) return false;
    const char c = peek();
    if (c == '"') {
      std::string dummy;
      return read_string(dummy);
    }
    if (c == 't' || c == 'f') {
      bool dummy = false;
      return read_bool(dummy);
    }
    if (c == 'n' && src_.compare(pos_, 4, "null") == 0) {
      pos_ += 4;
      return true;
    }
    if (c == '-' || std::isdigit(static_cast<unsigned char>(c))) {
      double dummy = 0.0;
      return read_number(dummy);
    }
    if (c == '[') {
      pos_++;
      if (consume(']')) return true;
      while (true) {
        if (!skip_value(depth + 1)) return false;
        if (consume(']')) return true;
        if (!consume(',')) return false;
      }
    }
    if (c == '{') {
      pos_++;
      if (consume('}')) return true;
      while (true) {
        std::string key;
        if (!read_string(key) || !consume(':') || !skip_value(depth + 1)) return false;
        if (consume('}')) return true;
        if (!consume(',')) return false;
      }
    }
    return false;
  }

private:
  const std::string& src_;
  size_t pos_ = 0;
};

bool read_float_array(JsonReader& r, std::vector<float>& out, size_t max_len = 512) {
  out.clear();
  if (!r.consume('[')) return false;
  if (r.consume(']')) return true;
  while (true) {
    double v = 0.0;
    if (!r.read_number(v)) return false;
    if (out.size() < max_len) out.push_back(static_cast<float>(v));
    if (r.consume(']')) return true;
    if (!r.consume(',')) return false;
  }
}

bool read_string_array(JsonReader& r, std::vector<std::string>& out, size_t max_len = 32) {
  out.clear();
  if (!r.consume('[')) return false;
  if (r.consume(']')) return true;
  while (true) {
    std::string s;
    if (!r.read_string(s)) return false;
    if (out.size() < max_len) out.push_back(std::move(s));
    if (r.consume(']')) return true;
    if (!r.consume(',')) return false;
  }
}

bool read_person_sample(JsonReader& r, PersonSample& sample) {
  if (!r.consume('{')) return false;
  if (r.consume('}')) return true;
  while (true) {
    std::string key;
    if (!r.read_string(key) || !r.consume(':')) return false;
    if (key == "model") {
      if (!r.read_string(sample.model)) return false;
    } else if (key == "embedding") {
      if (!read_float_array(r, sample.embedding)) return false;
    } else {
      if (!r.skip_value()) return false;
    }
    if (r.consume('}')) return true;
    if (!r.consume(',')) return false;
  }
}

bool read_known_person(JsonReader& r, KnownPerson& person) {
  if (!r.consume('{')) return false;
  if (r.consume('}')) return true;
  while (true) {
    std::string key;
    if (!r.read_string(key) || !r.consume(':')) return false;
    if (key == "id") {
      if (!r.read_string(person.id)) return false;
    } else if (key == "name") {
      if (!r.read_string(person.name)) return false;
    } else if (key == "samples") {
      if (!r.consume('[')) return false;
      if (!r.consume(']')) {
        while (true) {
          PersonSample s;
          if (!read_person_sample(r, s)) return false;
          if (!s.model.empty() && !s.embedding.empty() && person.samples.size() < 16) {
            person.samples.push_back(std::move(s));
          }
          if (r.consume(']')) break;
          if (!r.consume(',')) return false;
        }
      }
    } else {
      if (!r.skip_value()) return false;
    }
    if (r.consume('}')) return true;
    if (!r.consume(',')) return false;
  }
}

} // namespace

bool parse_vision_config_json(const std::string& json, VisionConfig& out) {
  JsonReader r(json);
  if (!r.consume('{')) return false;
  if (r.consume('}')) return true;

  VisionConfig parsed = out;
  parsed.known_people.clear();

  while (true) {
    std::string key;
    if (!r.read_string(key) || !r.consume(':')) return false;
    if (key == "mode") {
      if (!r.read_string(parsed.mode)) return false;
    } else if (key == "targets") {
      if (!read_string_array(r, parsed.targets)) return false;
    } else if (key == "recognizePeople") {
      if (!r.read_bool(parsed.recognize_people)) return false;
    } else if (key == "enablePackageHeuristic") {
      if (!r.read_bool(parsed.enable_package_heuristic)) return false;
    } else if (key == "threads") {
      double n = 1.0;
      if (!r.read_number(n)) return false;
      parsed.threads = std::clamp(static_cast<int>(n), 1, 4);
    } else if (key == "maxDetections") {
      double n = 8.0;
      if (!r.read_number(n)) return false;
      parsed.max_detections = std::clamp(static_cast<int>(n), 1, 16);
    } else if (key == "minConfidence") {
      double n = 0.38;
      if (!r.read_number(n)) return false;
      parsed.min_confidence = std::clamp(static_cast<float>(n), 0.15f, 0.95f);
    } else if (key == "objectModelPath") {
      if (!r.read_string(parsed.object_model_path)) return false;
    } else if (key == "faceDetectModelPath") {
      if (!r.read_string(parsed.face_detect_model_path)) return false;
    } else if (key == "faceRecModelPath") {
      if (!r.read_string(parsed.face_rec_model_path)) return false;
    } else if (key == "ortLibPath") {
      if (!r.read_string(parsed.ort_lib_path)) return false;
    } else if (key == "knownPeople") {
      if (!r.consume('[')) return false;
      if (!r.consume(']')) {
        while (true) {
          KnownPerson p;
          if (!read_known_person(r, p)) return false;
          if (!p.id.empty() && !p.name.empty() && parsed.known_people.size() < 128) {
            parsed.known_people.push_back(std::move(p));
          }
          if (r.consume(']')) break;
          if (!r.consume(',')) return false;
        }
      }
    } else {
      if (!r.skip_value()) return false;
    }
    if (r.consume('}')) break;
    if (!r.consume(',')) return false;
  }

  out = std::move(parsed);
  return true;
}

bool load_vision_config_file(const std::string& path, VisionConfig& out) {
  std::ifstream file(path, std::ios::binary);
  if (!file.is_open()) return false;
  std::ostringstream ss;
  ss << file.rdbuf();
  const std::string content = ss.str();
  if (content.size() > 2 * 1024 * 1024) return false;
  return parse_vision_config_json(content, out);
}

std::string json_escape(const std::string& value) {
  std::string out;
  out.reserve(value.size() + 8);
  for (unsigned char c : value) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          std::ostringstream hex;
          hex << "\\u" << std::hex << std::setw(4) << std::setfill('0') << static_cast<int>(c);
          out += hex.str();
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

std::string format_capabilities_json(const EngineCapabilities& caps) {
  std::ostringstream out;
  out << "{\"ortAvailable\":" << (caps.ort_available ? "true" : "false")
      << ",\"objectModelLoaded\":" << (caps.object_model_loaded ? "true" : "false")
      << ",\"faceDetectLoaded\":" << (caps.face_detect_loaded ? "true" : "false")
      << ",\"faceRecLoaded\":" << (caps.face_rec_loaded ? "true" : "false")
      << ",\"objectBackend\":\"" << json_escape(caps.object_backend)
      << "\",\"personBackend\":\"" << json_escape(caps.person_backend) << "\"}";
  return out.str();
}

std::string format_detections_frame_json(
  uint64_t frame_index,
  bool calibrated,
  int processing_ms,
  const std::vector<Detection>& detections
) {
  std::ostringstream out;
  out << std::fixed << std::setprecision(4);
  out << "{\"type\":\"frame\",\"frameIndex\":" << frame_index
      << ",\"frameWidth\":" << WIDTH << ",\"frameHeight\":" << HEIGHT
      << ",\"calibrated\":" << (calibrated ? "true" : "false")
      << ",\"processingMs\":" << processing_ms << ",\"detections\":[";

  for (size_t i = 0; i < detections.size(); ++i) {
    if (i > 0) out << ",";
    const auto& det = detections[i];
    const auto nbox = normalize_rect(det.box, WIDTH, HEIGHT);
    out << "{\"kind\":\"" << json_escape(det.kind)
        << "\",\"label\":\"" << json_escape(det.label.empty() ? det.kind : det.label)
        << "\",\"confidence\":" << det.confidence
        << ",\"trackId\":" << det.track_id
        << ",\"frameIndex\":" << det.frame_index
        << ",\"box\":[" << det.box.x1 << "," << det.box.y1 << "," << det.box.x2 << "," << det.box.y2 << "]"
        << ",\"normalizedBox\":[" << nbox.x1 << "," << nbox.y1 << "," << nbox.x2 << "," << nbox.y2 << "]";
    if (!det.person_id.empty()) {
      out << ",\"personId\":\"" << json_escape(det.person_id)
          << "\",\"personName\":\"" << json_escape(det.person_name)
          << "\",\"personScore\":" << det.person_score;
    }
    if (det.stationary_frames > 0) {
      out << ",\"stationaryFrames\":" << det.stationary_frames;
    }
    out << "}";
  }

  out << "]}";
  return out.str();
}

} // namespace haus::vision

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
#include <filesystem>

#if defined(__has_include)
#if __has_include(<onnxruntime_c_api.h>)
#include <onnxruntime_c_api.h>
#define HAUS_ORT_HEADER_FOUND 1
#elif __has_include(<onnxruntime/core/session/onnxruntime_c_api.h>)
#include <onnxruntime/core/session/onnxruntime_c_api.h>
#define HAUS_ORT_HEADER_FOUND 1
#endif
#endif

#if defined(HAUS_ORT_HEADER_FOUND) && !defined(_WIN32)
#include <dlfcn.h>
#define HAUS_ORT_RUNTIME_ENABLED 1
#endif

namespace haus::vision {

namespace {

#if defined(HAUS_ORT_RUNTIME_ENABLED)

inline bool ort_ok(const OrtApi* api, OrtStatus* status) {
  if (status == nullptr) return true;
  api->ReleaseStatus(status);
  return false;
}

// Bilinear resize BGR24 crop -> NCHW float tensor. When `letterbox` is true, fills square `dst_w == dst_h` top-left proportionally and returns inverse scale.
float preprocess_bgr_nchw(
  const uint8_t* bgr,
  int src_w,
  int src_h,
  const Rect& crop,
  int dst_w,
  int dst_h,
  bool swap_rb,
  bool letterbox,
  const std::array<float, 3>& mean,
  const std::array<float, 3>& inv_std,
  std::vector<float>& out
) {
  const size_t plane = static_cast<size_t>(dst_w * dst_h);
  if (letterbox) out.assign(3 * plane, 0.0f);
  else out.resize(3 * plane);

  const int cw = std::max(1, crop.width());
  const int ch = std::max(1, crop.height());
  const float scale_u = static_cast<float>(dst_w) / static_cast<float>(cw);
  const float scale_v = static_cast<float>(dst_h) / static_cast<float>(ch);
  const float inv_x = letterbox ? (1.0f / std::min(scale_u, scale_v)) : (1.0f / scale_u);
  const float inv_y = letterbox ? inv_x : (1.0f / scale_v);
  const int rw = letterbox ? std::clamp(static_cast<int>(std::lround(cw / inv_x)), 1, dst_w) : dst_w;
  const int rh = letterbox ? std::clamp(static_cast<int>(std::lround(ch / inv_y)), 1, dst_h) : dst_h;

  for (int y = 0; y < rh; ++y) {
    const float sy = static_cast<float>(crop.y1) + (static_cast<float>(y) + 0.5f) * inv_y - 0.5f;
    const int y0 = std::clamp(static_cast<int>(std::floor(sy)), 0, src_h - 1);
    const int y1 = std::min(src_h - 1, y0 + 1);
    const float fy = std::clamp(sy - static_cast<float>(y0), 0.0f, 1.0f);
    for (int x = 0; x < rw; ++x) {
      const float sx = static_cast<float>(crop.x1) + (static_cast<float>(x) + 0.5f) * inv_x - 0.5f;
      const int x0 = std::clamp(static_cast<int>(std::floor(sx)), 0, src_w - 1);
      const int x1 = std::min(src_w - 1, x0 + 1);
      const float fx = std::clamp(sx - static_cast<float>(x0), 0.0f, 1.0f);
      const int i00 = (y0 * src_w + x0) * 3;
      const int i01 = (y0 * src_w + x1) * 3;
      const int i10 = (y1 * src_w + x0) * 3;
      const int i11 = (y1 * src_w + x1) * 3;
      const size_t dst_idx = static_cast<size_t>(y * dst_w + x);
      for (int c = 0; c < 3; ++c) {
        const int sc = swap_rb ? (2 - c) : c;
        const float top = static_cast<float>(bgr[i00 + sc]) * (1.0f - fx) + static_cast<float>(bgr[i01 + sc]) * fx;
        const float bot = static_cast<float>(bgr[i10 + sc]) * (1.0f - fx) + static_cast<float>(bgr[i11 + sc]) * fx;
        const float val = top * (1.0f - fy) + bot * fy;
        out[static_cast<size_t>(c) * plane + dst_idx] = (val - mean[static_cast<size_t>(c)]) * inv_std[static_cast<size_t>(c)];
      }
    }
  }
  return inv_x;
}

struct SessionBundle {
  OrtSession* session = nullptr;
  std::string input_name;
  std::vector<std::string> output_names;
  std::vector<const char*> output_cstrs;
  int input_size = 416;
  bool is_nanodet = false;
};

#endif

} // namespace

struct OrtVisionEngine::Impl {
#if defined(HAUS_ORT_RUNTIME_ENABLED)
  void* lib_handle = nullptr;
  const OrtApi* api = nullptr;
  OrtEnv* env = nullptr;
  OrtMemoryInfo* mem_info = nullptr;
  SessionBundle object_model{};
  SessionBundle face_detect{};
  SessionBundle face_rec{};
  std::vector<float> input_buf;
  std::vector<float> face_det_buf;
  std::vector<float> face_buf;

  void release_session(SessionBundle& bundle) {
    if (bundle.session != nullptr && api != nullptr) {
      api->ReleaseSession(bundle.session);
      bundle.session = nullptr;
    }
    bundle.output_names.clear();
    bundle.output_cstrs.clear();
  }

  void release_all() {
    release_session(object_model);
    release_session(face_detect);
    release_session(face_rec);
    if (mem_info != nullptr && api != nullptr) {
      api->ReleaseMemoryInfo(mem_info);
      mem_info = nullptr;
    }
    if (env != nullptr && api != nullptr) {
      api->ReleaseEnv(env);
      env = nullptr;
    }
    if (lib_handle != nullptr) {
      dlclose(lib_handle);
      lib_handle = nullptr;
    }
    api = nullptr;
  }

  bool load_session(const std::string& path, int threads, SessionBundle& out) {
    if (path.empty() || !std::filesystem::is_regular_file(path)) return false;
    OrtSessionOptions* opts = nullptr;
    if (!ort_ok(api, api->CreateSessionOptions(&opts))) return false;
    (void)api->SetIntraOpNumThreads(opts, std::clamp(threads, 1, 2));
    (void)api->SetInterOpNumThreads(opts, 1);
    (void)api->SetSessionGraphOptimizationLevel(opts, ORT_ENABLE_ALL);

    OrtSession* session = nullptr;
    const bool created = ort_ok(api, api->CreateSession(env, path.c_str(), opts, &session));
    api->ReleaseSessionOptions(opts);
    if (!created || session == nullptr) return false;

    OrtAllocator* allocator = nullptr;
    char* in_name = nullptr;
    if (!ort_ok(api, api->GetAllocatorWithDefaultOptions(&allocator)) ||
        !ort_ok(api, api->SessionGetInputName(session, 0, allocator, &in_name))) {
      api->ReleaseSession(session);
      return false;
    }
    out.input_name = in_name;
    (void)api->AllocatorFree(allocator, in_name);

    OrtTypeInfo* in_type = nullptr;
    if (ort_ok(api, api->SessionGetInputTypeInfo(session, 0, &in_type)) && in_type != nullptr) {
      const OrtTensorTypeAndShapeInfo* tensor_info = nullptr;
      size_t dims_count = 0;
      std::array<int64_t, 4> dims{};
      if (ort_ok(api, api->CastTypeInfoToTensorInfo(in_type, &tensor_info)) &&
          tensor_info != nullptr &&
          ort_ok(api, api->GetDimensionsCount(tensor_info, &dims_count)) && dims_count == 4 &&
          ort_ok(api, api->GetDimensions(tensor_info, dims.data(), 4)) &&
          dims[2] >= 64 && dims[2] <= 1280) {
        out.input_size = static_cast<int>(dims[2]);
      }
      api->ReleaseTypeInfo(in_type);
    }

    size_t out_count = 0;
    if (!ort_ok(api, api->SessionGetOutputCount(session, &out_count)) || out_count == 0) {
      api->ReleaseSession(session);
      return false;
    }

    out.output_names.clear();
    for (size_t i = 0; i < out_count; ++i) {
      char* name = nullptr;
      if (!ort_ok(api, api->SessionGetOutputName(session, i, allocator, &name))) {
        api->ReleaseSession(session);
        return false;
      }
      out.output_names.emplace_back(name);
      (void)api->AllocatorFree(allocator, name);
    }
    out.output_cstrs.clear();
    for (const auto& s : out.output_names) out.output_cstrs.push_back(s.c_str());
    out.is_nanodet = (out_count == 6 || out_count == 8);
    out.session = session;
    return true;
  }

  std::vector<FaceDetection> run_yunet(const uint8_t* bgr_data, int width, int height, const Rect& crop) {
    std::vector<FaceDetection> faces;
    if (face_detect.session == nullptr) return faces;
    const int sz = face_detect.input_size > 0 ? face_detect.input_size : 640;
    const float inv_scale = preprocess_bgr_nchw(
      bgr_data, width, height, crop, sz, sz, false, true, {0.0f, 0.0f, 0.0f}, {1.0f, 1.0f, 1.0f}, face_det_buf);
    const std::array<int64_t, 4> shape = {1, 3, sz, sz};
    OrtValue* in_tensor = nullptr;
    if (!ort_ok(api, api->CreateTensorWithDataAsOrtValue(
          mem_info, face_det_buf.data(), face_det_buf.size() * sizeof(float),
          shape.data(), shape.size(), ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &in_tensor))) {
      return faces;
    }
    const char* in_names[] = {face_detect.input_name.c_str()};
    std::vector<OrtValue*> outputs(face_detect.output_cstrs.size(), nullptr);
    const bool ran = ort_ok(api, api->Run(
      face_detect.session, nullptr, in_names, &in_tensor, 1,
      face_detect.output_cstrs.data(), face_detect.output_cstrs.size(), outputs.data()));
    api->ReleaseValue(in_tensor);

    if (ran && outputs.size() == 12) {
      std::array<const float*, 3> cls{}, obj{}, bbox{}, kps{};
      auto stride_slot = [&](const std::string& name, size_t idx) -> int {
        if (name.ends_with("_8") || idx % 3 == 0) return 0;
        if (name.ends_with("_16") || idx % 3 == 1) return 1;
        return 2;
      };
      for (size_t i = 0; i < outputs.size(); ++i) {
        float* ptr = nullptr;
        if (!ort_ok(api, api->GetTensorMutableData(outputs[i], reinterpret_cast<void**>(&ptr))) || ptr == nullptr) continue;
        const std::string& nm = face_detect.output_names[i];
        const int s = stride_slot(nm, i);
        if (nm.rfind("cls", 0) == 0 || i < 3) cls[static_cast<size_t>(s)] = ptr;
        else if (nm.rfind("obj", 0) == 0 || (i >= 3 && i < 6)) obj[static_cast<size_t>(s)] = ptr;
        else if (nm.rfind("bbox", 0) == 0 || (i >= 6 && i < 9)) bbox[static_cast<size_t>(s)] = ptr;
        else kps[static_cast<size_t>(s)] = ptr;
      }
      faces = decode_yunet_outputs(cls, obj, bbox, kps, sz, 0.55f, crop.x1, crop.y1, inv_scale);
    }
    for (OrtValue* val : outputs) {
      if (val != nullptr) api->ReleaseValue(val);
    }
    return faces;
  }

  ~Impl() { release_all(); }
#endif
};

OrtVisionEngine::OrtVisionEngine() : impl_(std::make_unique<Impl>()) {}
OrtVisionEngine::~OrtVisionEngine() = default;

void OrtVisionEngine::initialize(const VisionConfig& config) {
  caps_ = {};
  caps_.person_backend = config.recognize_people ? "appearance" : "off";

#if defined(HAUS_ORT_RUNTIME_ENABLED)
  impl_->release_all();
  std::vector<std::string> candidates;
  if (!config.ort_lib_path.empty()) candidates.push_back(config.ort_lib_path);
  candidates.emplace_back("libonnxruntime.so");
  candidates.emplace_back("libonnxruntime.so.1");
  candidates.emplace_back("/usr/local/lib/libonnxruntime.so");
  candidates.emplace_back("/usr/lib/aarch64-linux-gnu/libonnxruntime.so");
  candidates.emplace_back("/usr/lib/x86_64-linux-gnu/libonnxruntime.so");
  candidates.emplace_back("/opt/homebrew/lib/libonnxruntime.dylib");

  for (const auto& lib : candidates) {
    if (void* handle = dlopen(lib.c_str(), RTLD_LAZY | RTLD_LOCAL); handle != nullptr) {
      impl_->lib_handle = handle;
      break;
    }
  }
  if (impl_->lib_handle == nullptr) return;

  using GetApiBaseFn = const OrtApiBase* (*)(void);
  auto get_api_base = reinterpret_cast<GetApiBaseFn>(dlsym(impl_->lib_handle, "OrtGetApiBase"));
  const OrtApiBase* base = get_api_base ? get_api_base() : nullptr;
  impl_->api = base ? base->GetApi(ORT_API_VERSION) : nullptr;
  if (impl_->api == nullptr ||
      !ort_ok(impl_->api, impl_->api->CreateEnv(ORT_LOGGING_LEVEL_ERROR, "haus-vision", &impl_->env)) ||
      !ort_ok(impl_->api, impl_->api->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &impl_->mem_info))) {
    impl_->release_all();
    return;
  }

  caps_.ort_available = true;
  if (impl_->load_session(config.object_model_path, config.threads, impl_->object_model)) {
    caps_.object_model_loaded = true;
    caps_.object_backend = impl_->object_model.is_nanodet ? "onnx-nanodet" : "onnx-yolo";
  }
  if (config.recognize_people &&
      impl_->load_session(config.face_detect_model_path, 1, impl_->face_detect)) {
    caps_.face_detect_loaded = true;
  }
  if (config.recognize_people &&
      impl_->load_session(config.face_rec_model_path, 1, impl_->face_rec)) {
    caps_.face_rec_loaded = true;
    caps_.person_backend = "onnx-sface";
  }
#else
  (void)config;
#endif
}

std::vector<Detection> OrtVisionEngine::detect_objects(const uint8_t* bgr_data, const VisionConfig& config) {
#if defined(HAUS_ORT_RUNTIME_ENABLED)
  if (!caps_.object_model_loaded || impl_->object_model.session == nullptr || bgr_data == nullptr) return {};

  auto& bundle = impl_->object_model;
  const int sz = bundle.input_size;
  const Rect full{.x1 = 0, .y1 = 0, .x2 = WIDTH, .y2 = HEIGHT};
  if (bundle.is_nanodet) {
    (void)preprocess_bgr_nchw(bgr_data, WIDTH, HEIGHT, full, sz, sz, false, false,
      {103.53f, 116.28f, 123.675f}, {1.0f / 57.375f, 1.0f / 57.12f, 1.0f / 58.395f}, impl_->input_buf);
  } else {
    (void)preprocess_bgr_nchw(bgr_data, WIDTH, HEIGHT, full, sz, sz, true, false,
      {0.0f, 0.0f, 0.0f}, {1.0f / 255.0f, 1.0f / 255.0f, 1.0f / 255.0f}, impl_->input_buf);
  }

  const std::array<int64_t, 4> shape = {1, 3, sz, sz};
  OrtValue* input_tensor = nullptr;
  if (!ort_ok(impl_->api, impl_->api->CreateTensorWithDataAsOrtValue(
        impl_->mem_info, impl_->input_buf.data(), impl_->input_buf.size() * sizeof(float),
        shape.data(), shape.size(), ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &input_tensor))) {
    return {};
  }

  const char* in_names[] = {bundle.input_name.c_str()};
  std::vector<OrtValue*> outputs(bundle.output_cstrs.size(), nullptr);
  const bool ran = ort_ok(impl_->api, impl_->api->Run(
    bundle.session, nullptr, in_names, &input_tensor, 1,
    bundle.output_cstrs.data(), bundle.output_cstrs.size(), outputs.data()));
  impl_->api->ReleaseValue(input_tensor);

  std::vector<Detection> detections;
  if (ran && bundle.is_nanodet && (outputs.size() == 6 || outputs.size() == 8)) {
    const size_t n_levels = outputs.size() / 2;
    std::vector<const float*> cls_ptrs(n_levels, nullptr);
    std::vector<const float*> reg_ptrs(n_levels, nullptr);
    constexpr std::array<int, 4> strides = {8, 16, 32, 64};
    for (OrtValue* val : outputs) {
      OrtTensorTypeAndShapeInfo* info = nullptr;
      if (!val || !ort_ok(impl_->api, impl_->api->GetTensorTypeAndShape(val, &info)) || !info) continue;
      size_t ndims = 0;
      std::array<int64_t, 3> odims{};
      float* ptr = nullptr;
      if (ort_ok(impl_->api, impl_->api->GetDimensionsCount(info, &ndims)) && ndims == 3 &&
          ort_ok(impl_->api, impl_->api->GetDimensions(info, odims.data(), 3)) &&
          ort_ok(impl_->api, impl_->api->GetTensorMutableData(val, reinterpret_cast<void**>(&ptr))) && ptr) {
        const int64_t cells = odims[1];
        const int64_t ch = odims[2];
        for (size_t l = 0; l < n_levels; ++l) {
          const int g = sz / strides[l];
          if (cells == static_cast<int64_t>(g) * g) {
            if (ch == 80) cls_ptrs[l] = ptr;
            else if (ch == 32) reg_ptrs[l] = ptr;
          }
        }
      }
      impl_->api->ReleaseTensorTypeAndShapeInfo(info);
    }
    detections = decode_nanodet_outputs(cls_ptrs, reg_ptrs, 80, sz, config);
  } else if (ran && !outputs.empty() && outputs[0] != nullptr) {
    OrtTensorTypeAndShapeInfo* info = nullptr;
    if (ort_ok(impl_->api, impl_->api->GetTensorTypeAndShape(outputs[0], &info)) && info != nullptr) {
      size_t ndims = 0;
      std::array<int64_t, 3> odims{};
      float* ptr = nullptr;
      if (ort_ok(impl_->api, impl_->api->GetDimensionsCount(info, &ndims)) && ndims == 3 &&
          ort_ok(impl_->api, impl_->api->GetDimensions(info, odims.data(), 3)) &&
          ort_ok(impl_->api, impl_->api->GetTensorMutableData(outputs[0], reinterpret_cast<void**>(&ptr))) && ptr) {
        const bool channels_first = odims[1] < odims[2];
        detections = decode_yolo_output(
          ptr,
          static_cast<int>(channels_first ? odims[1] : odims[2]),
          static_cast<int>(channels_first ? odims[2] : odims[1]),
          channels_first, sz, config);
      }
      impl_->api->ReleaseTensorTypeAndShapeInfo(info);
    }
  }

  for (OrtValue* val : outputs) {
    if (val != nullptr) impl_->api->ReleaseValue(val);
  }
  return detections;
#else
  (void)bgr_data;
  (void)config;
  return {};
#endif
}

bool OrtVisionEngine::extract_face_embedding(
  const uint8_t* bgr_data,
  int width,
  int height,
  const Rect& person_box,
  ExtractedEmbedding& out
) {
#if defined(HAUS_ORT_RUNTIME_ENABLED)
  if (!caps_.face_rec_loaded || impl_->face_rec.session == nullptr || bgr_data == nullptr) return false;
  const Rect clamped = clamp_rect(person_box, width, height);
  if (clamped.width() < 12 || clamped.height() < 16) return false;

  constexpr int face_sz = 112;
  Rect face_rect{};
  if (caps_.face_detect_loaded) {
    const int pad_x = std::max(8, clamped.width() / 6);
    const int pad_y = std::max(8, clamped.height() / 10);
    const Rect search_crop = clamp_rect({
      .x1 = clamped.x1 - pad_x,
      .y1 = clamped.y1 - pad_y,
      .x2 = clamped.x2 + pad_x,
      .y2 = std::min(clamped.y2, clamped.y1 + std::max(24, (clamped.height() * 68) / 100)),
    }, width, height);
    const auto faces = impl_->run_yunet(bgr_data, width, height, search_crop);
    if (faces.empty()) return false;
    face_rect = clamp_rect(faces[0].box, width, height);
    warp_aligned_face_nchw(bgr_data, width, height, faces[0], impl_->face_buf);
  } else {
    face_rect = {
      .x1 = clamped.x1,
      .y1 = clamped.y1,
      .x2 = clamped.x2,
      .y2 = std::min(clamped.y2, clamped.y1 + std::max(16, (clamped.height() * 55) / 100)),
    };
    (void)preprocess_bgr_nchw(bgr_data, width, height, face_rect, face_sz, face_sz, true, false,
      {0.0f, 0.0f, 0.0f}, {1.0f, 1.0f, 1.0f}, impl_->face_buf);
  }

  const std::array<int64_t, 4> shape = {1, 3, face_sz, face_sz};
  OrtValue* input_tensor = nullptr;
  if (!ort_ok(impl_->api, impl_->api->CreateTensorWithDataAsOrtValue(
        impl_->mem_info, impl_->face_buf.data(), impl_->face_buf.size() * sizeof(float),
        shape.data(), shape.size(), ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &input_tensor))) {
    return false;
  }

  const char* in_names[] = {impl_->face_rec.input_name.c_str()};
  OrtValue* output_tensor = nullptr;
  const bool ran = ort_ok(impl_->api, impl_->api->Run(
    impl_->face_rec.session, nullptr, in_names, &input_tensor, 1,
    impl_->face_rec.output_cstrs.data(), 1, &output_tensor));
  impl_->api->ReleaseValue(input_tensor);
  if (!ran || output_tensor == nullptr) {
    if (output_tensor != nullptr) impl_->api->ReleaseValue(output_tensor);
    return false;
  }

  float* ptr = nullptr;
  bool ok = false;
  if (ort_ok(impl_->api, impl_->api->GetTensorMutableData(output_tensor, reinterpret_cast<void**>(&ptr))) && ptr) {
    out.model = "sface-v1";
    out.embedding.assign(ptr, ptr + SFACE_DIM);
    l2_normalize(out.embedding);
    out.face_detected = true;
    out.face_box = face_rect;
    ok = true;
  }
  impl_->api->ReleaseValue(output_tensor);
  return ok;
#else
  (void)bgr_data; (void)width; (void)height; (void)person_box; (void)out;
  return false;
#endif
}

} // namespace haus::vision

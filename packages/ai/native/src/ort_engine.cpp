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

// Bilinear resize BGR24 region -> NCHW float buffer.
void preprocess_bgr_crop_nchw(
  const uint8_t* bgr,
  int src_w,
  int src_h,
  const Rect& crop,
  int dst_w,
  int dst_h,
  bool swap_rb,
  const std::array<float, 3>& mean,
  const std::array<float, 3>& inv_std,
  std::vector<float>& out
) {
  out.resize(static_cast<size_t>(3 * dst_w * dst_h));
  const int cw = std::max(1, crop.width());
  const int ch = std::max(1, crop.height());
  const float scale_x = static_cast<float>(cw) / static_cast<float>(dst_w);
  const float scale_y = static_cast<float>(ch) / static_cast<float>(dst_h);
  const size_t plane = static_cast<size_t>(dst_w * dst_h);

  for (int y = 0; y < dst_h; ++y) {
    const float sy = static_cast<float>(crop.y1) + (static_cast<float>(y) + 0.5f) * scale_y - 0.5f;
    const int y0 = std::clamp(static_cast<int>(std::floor(sy)), 0, src_h - 1);
    const int y1 = std::min(src_h - 1, y0 + 1);
    const float fy = std::clamp(sy - static_cast<float>(y0), 0.0f, 1.0f);

    for (int x = 0; x < dst_w; ++x) {
      const float sx = static_cast<float>(crop.x1) + (static_cast<float>(x) + 0.5f) * scale_x - 0.5f;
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
}

struct SessionBundle {
  OrtSession* session = nullptr;
  std::string input_name;
  std::vector<std::string> output_names;
  std::vector<const char*> output_cstrs;
  int input_size = 416;
  bool is_nanodet = false;
  int num_classes = 80;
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
    if (auto* st = api->CreateSessionOptions(&opts); st != nullptr) {
      api->ReleaseStatus(st);
      return false;
    }
    (void)api->SetIntraOpNumThreads(opts, std::clamp(threads, 1, 2));
    (void)api->SetInterOpNumThreads(opts, 1);
    (void)api->SetSessionGraphOptimizationLevel(opts, ORT_ENABLE_ALL);

    OrtSession* session = nullptr;
    OrtStatus* status = api->CreateSession(env, path.c_str(), opts, &session);
    api->ReleaseSessionOptions(opts);
    if (status != nullptr || session == nullptr) {
      if (status != nullptr) api->ReleaseStatus(status);
      return false;
    }

    OrtAllocator* allocator = nullptr;
    if (auto* st = api->GetAllocatorWithDefaultOptions(&allocator); st != nullptr) {
      api->ReleaseStatus(st);
      api->ReleaseSession(session);
      return false;
    }

    char* in_name = nullptr;
    if (auto* st = api->SessionGetInputName(session, 0, allocator, &in_name); st != nullptr) {
      api->ReleaseStatus(st);
      api->ReleaseSession(session);
      return false;
    }
    out.input_name = in_name;
    (void)api->AllocatorFree(allocator, in_name);

    OrtTypeInfo* in_type = nullptr;
    if (auto* st = api->SessionGetInputTypeInfo(session, 0, &in_type); st == nullptr && in_type != nullptr) {
      const OrtTensorTypeAndShapeInfo* tensor_info = nullptr;
      if (auto* st2 = api->CastTypeInfoToTensorInfo(in_type, &tensor_info); st2 == nullptr && tensor_info != nullptr) {
        size_t dims_count = 0;
        if (auto* st3 = api->GetDimensionsCount(tensor_info, &dims_count); st3 == nullptr && dims_count == 4) {
          std::array<int64_t, 4> dims{};
          if (auto* st4 = api->GetDimensions(tensor_info, dims.data(), 4); st4 == nullptr) {
            if (dims[2] >= 64 && dims[2] <= 1280) out.input_size = static_cast<int>(dims[2]);
          } else {
            api->ReleaseStatus(st4);
          }
        } else if (st3 != nullptr) {
          api->ReleaseStatus(st3);
        }
      } else if (st2 != nullptr) {
        api->ReleaseStatus(st2);
      }
      api->ReleaseTypeInfo(in_type);
    } else if (st != nullptr) {
      api->ReleaseStatus(st);
    }

    size_t out_count = 0;
    if (auto* st = api->SessionGetOutputCount(session, &out_count); st != nullptr || out_count == 0) {
      if (st != nullptr) api->ReleaseStatus(st);
      api->ReleaseSession(session);
      return false;
    }

    out.output_names.clear();
    for (size_t i = 0; i < out_count; ++i) {
      char* name = nullptr;
      if (auto* st = api->SessionGetOutputName(session, i, allocator, &name); st != nullptr) {
        api->ReleaseStatus(st);
        api->ReleaseSession(session);
        return false;
      }
      out.output_names.emplace_back(name);
      (void)api->AllocatorFree(allocator, name);
    }
    out.output_cstrs.clear();
    for (const auto& s : out.output_names) out.output_cstrs.push_back(s.c_str());
    out.is_nanodet = (out_count == 8);
    out.session = session;
    return true;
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
    void* handle = dlopen(lib.c_str(), RTLD_LAZY | RTLD_LOCAL);
    if (handle != nullptr) {
      impl_->lib_handle = handle;
      break;
    }
  }
  if (impl_->lib_handle == nullptr) return;

  using GetApiBaseFn = const OrtApiBase* (*)(void);
  auto get_api_base = reinterpret_cast<GetApiBaseFn>(dlsym(impl_->lib_handle, "OrtGetApiBase"));
  if (get_api_base == nullptr) {
    impl_->release_all();
    return;
  }
  const OrtApiBase* base = get_api_base();
  if (base == nullptr) {
    impl_->release_all();
    return;
  }
  impl_->api = base->GetApi(ORT_API_VERSION);
  if (impl_->api == nullptr) {
    impl_->release_all();
    return;
  }

  if (auto* st = impl_->api->CreateEnv(ORT_LOGGING_LEVEL_ERROR, "haus-vision", &impl_->env); st != nullptr) {
    impl_->api->ReleaseStatus(st);
    impl_->release_all();
    return;
  }
  if (auto* st = impl_->api->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &impl_->mem_info); st != nullptr) {
    impl_->api->ReleaseStatus(st);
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
  if (!caps_.object_model_loaded || impl_->object_model.session == nullptr || bgr_data == nullptr) {
    return {};
  }

  auto& bundle = impl_->object_model;
  const int sz = bundle.input_size;
  const Rect full{.x1 = 0, .y1 = 0, .x2 = WIDTH, .y2 = HEIGHT};
  if (bundle.is_nanodet) {
    preprocess_bgr_crop_nchw(
      bgr_data, WIDTH, HEIGHT, full, sz, sz, false,
      {103.53f, 116.28f, 123.675f},
      {1.0f / 57.375f, 1.0f / 57.12f, 1.0f / 58.395f},
      impl_->input_buf
    );
  } else {
    preprocess_bgr_crop_nchw(
      bgr_data, WIDTH, HEIGHT, full, sz, sz, true,
      {0.0f, 0.0f, 0.0f},
      {1.0f / 255.0f, 1.0f / 255.0f, 1.0f / 255.0f},
      impl_->input_buf
    );
  }

  const std::array<int64_t, 4> shape = {1, 3, sz, sz};
  OrtValue* input_tensor = nullptr;
  if (auto* st = impl_->api->CreateTensorWithDataAsOrtValue(
        impl_->mem_info,
        impl_->input_buf.data(),
        impl_->input_buf.size() * sizeof(float),
        shape.data(),
        shape.size(),
        ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT,
        &input_tensor);
      st != nullptr) {
    impl_->api->ReleaseStatus(st);
    return {};
  }

  const char* in_names[] = {bundle.input_name.c_str()};
  std::vector<OrtValue*> outputs(bundle.output_cstrs.size(), nullptr);
  OrtStatus* run_st = impl_->api->Run(
    bundle.session,
    nullptr,
    in_names,
    &input_tensor,
    1,
    bundle.output_cstrs.data(),
    bundle.output_cstrs.size(),
    outputs.data()
  );
  impl_->api->ReleaseValue(input_tensor);

  std::vector<Detection> detections;
  if (run_st != nullptr) {
    impl_->api->ReleaseStatus(run_st);
  } else if (bundle.is_nanodet && outputs.size() == 8) {
    std::vector<const float*> cls_ptrs(4, nullptr);
    std::vector<const float*> reg_ptrs(4, nullptr);
    for (size_t i = 0; i < 4; ++i) {
      float* cp = nullptr;
      float* rp = nullptr;
      if (auto* s1 = impl_->api->GetTensorMutableData(outputs[i * 2], reinterpret_cast<void**>(&cp)); s1 == nullptr) {
        cls_ptrs[i] = cp;
      } else {
        impl_->api->ReleaseStatus(s1);
      }
      if (auto* s2 = impl_->api->GetTensorMutableData(outputs[i * 2 + 1], reinterpret_cast<void**>(&rp)); s2 == nullptr) {
        reg_ptrs[i] = rp;
      } else {
        impl_->api->ReleaseStatus(s2);
      }
    }
    detections = decode_nanodet_outputs(cls_ptrs, reg_ptrs, 80, sz, config);
  } else if (!outputs.empty() && outputs[0] != nullptr) {
    OrtTensorTypeAndShapeInfo* info = nullptr;
    if (auto* s1 = impl_->api->GetTensorTypeAndShape(outputs[0], &info); s1 == nullptr && info != nullptr) {
      size_t ndims = 0;
      if (auto* s2 = impl_->api->GetDimensionsCount(info, &ndims); s2 == nullptr && ndims == 3) {
        std::array<int64_t, 3> odims{};
        if (auto* s3 = impl_->api->GetDimensions(info, odims.data(), 3); s3 == nullptr) {
          float* ptr = nullptr;
          if (auto* s4 = impl_->api->GetTensorMutableData(outputs[0], reinterpret_cast<void**>(&ptr)); s4 == nullptr && ptr != nullptr) {
            const bool channels_first = odims[1] < odims[2];
            const int channels = static_cast<int>(channels_first ? odims[1] : odims[2]);
            const int anchors = static_cast<int>(channels_first ? odims[2] : odims[1]);
            detections = decode_yolo_output(ptr, channels, anchors, channels_first, sz, config);
          } else if (s4 != nullptr) {
            impl_->api->ReleaseStatus(s4);
          }
        } else {
          impl_->api->ReleaseStatus(s3);
        }
      } else if (s2 != nullptr) {
        impl_->api->ReleaseStatus(s2);
      }
      impl_->api->ReleaseTensorTypeAndShapeInfo(info);
    } else if (s1 != nullptr) {
      impl_->api->ReleaseStatus(s1);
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
  if (!caps_.face_rec_loaded || impl_->face_rec.session == nullptr || bgr_data == nullptr) {
    return false;
  }

  // Crop upper 50% of person bounding box for head/face region (low cost on Raspberry Pi).
  const Rect clamped = clamp_rect(person_box, width, height);
  if (clamped.width() < 12 || clamped.height() < 16) return false;
  Rect head_box{
    .x1 = clamped.x1,
    .y1 = clamped.y1,
    .x2 = clamped.x2,
    .y2 = std::min(clamped.y2, clamped.y1 + std::max(16, (clamped.height() * 55) / 100)),
  };

  // Run SFace 112x112 face embedding on head crop.
  constexpr int face_sz = 112;
  preprocess_bgr_crop_nchw(
    bgr_data, width, height, head_box, face_sz, face_sz, false,
    {0.0f, 0.0f, 0.0f},
    {1.0f, 1.0f, 1.0f},
    impl_->face_buf
  );

  const std::array<int64_t, 4> shape = {1, 3, face_sz, face_sz};
  OrtValue* input_tensor = nullptr;
  if (auto* st = impl_->api->CreateTensorWithDataAsOrtValue(
        impl_->mem_info,
        impl_->face_buf.data(),
        impl_->face_buf.size() * sizeof(float),
        shape.data(),
        shape.size(),
        ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT,
        &input_tensor);
      st != nullptr) {
    impl_->api->ReleaseStatus(st);
    return false;
  }

  const char* in_names[] = {impl_->face_rec.input_name.c_str()};
  OrtValue* output_tensor = nullptr;
  OrtStatus* run_st = impl_->api->Run(
    impl_->face_rec.session,
    nullptr,
    in_names,
    &input_tensor,
    1,
    impl_->face_rec.output_cstrs.data(),
    1,
    &output_tensor
  );
  impl_->api->ReleaseValue(input_tensor);
  if (run_st != nullptr || output_tensor == nullptr) {
    if (run_st != nullptr) impl_->api->ReleaseStatus(run_st);
    if (output_tensor != nullptr) impl_->api->ReleaseValue(output_tensor);
    return false;
  }

  float* ptr = nullptr;
  bool ok = false;
  if (auto* st = impl_->api->GetTensorMutableData(output_tensor, reinterpret_cast<void**>(&ptr));
      st == nullptr && ptr != nullptr) {
    out.model = "sface-v1";
    out.embedding.assign(ptr, ptr + SFACE_DIM);
    l2_normalize(out.embedding);
    out.face_detected = true;
    out.face_box = head_box;
    ok = true;
  } else if (st != nullptr) {
    impl_->api->ReleaseStatus(st);
  }
  impl_->api->ReleaseValue(output_tensor);
  return ok;
#else
  (void)bgr_data;
  (void)width;
  (void)height;
  (void)person_box;
  (void)out;
  return false;
#endif
}

} // namespace haus::vision

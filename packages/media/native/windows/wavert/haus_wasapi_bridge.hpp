// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
/*
 * Haus Audio — Windows Virtual Endpoint Locator & WASAPI/WaveRT Capture Bridge
 * Strictly binds ONLY to the "Haus Audio" virtual render endpoint (`ROOT\HausAudioWaveRT`)
 * via MMDevice property inspection or the WaveRT control pipe — NEVER silently captures
 * unrelated physical default speakers.
 */
#pragma once

#include "haus_wavert.hpp"
#include <atomic>
#include <cstdint>
#include <cstring>
#include <cwchar>
#include <string>
#include <vector>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <mmdeviceapi.h>
#include <propvarutil.h>

namespace haus::win::wavert {

struct WindowsEndpointMatch {
    bool found{false};
    bool is_default_output{false};
    std::wstring endpoint_id;
    std::wstring friendly_name;
};

struct WasapiPresentationTimingSnapshot {
    bool valid{false};
    uint32_t sample_rate{0};
    uint32_t buffer_frames{0};
    uint32_t padding_frames{0};
    double stream_latency_ms{0.0};
    double buffer_queue_ms{0.0};
    double total_reported_latency_ms{0.0};
    uint64_t audio_clock_position{0};
    uint64_t audio_clock_frequency{0};
    uint64_t device_position{0};
    uint64_t qpc_100ns{0};
    uint64_t qpc_now_ticks{0};
    uint64_t qpc_frequency_hz{0};
    bool has_device_position{false};
};

class WasapiHausEndpointBridge {
  public:
    /// Enumerates active render endpoints and locates ONLY the Haus virtual endpoint.
    static WindowsEndpointMatch find_haus_virtual_endpoint() noexcept {
        WindowsEndpointMatch match{};
        IMMDeviceEnumerator* enumerator = nullptr;
        if (FAILED(::CoCreateInstance(
                __uuidof(MMDeviceEnumerator),
                nullptr,
                CLSCTX_ALL,
                __uuidof(IMMDeviceEnumerator),
                reinterpret_cast<void**>(&enumerator)
            )) ||
            !enumerator) {
            return match;
        }

        std::wstring default_id;
        IMMDevice* def_dev = nullptr;
        if (SUCCEEDED(enumerator->GetDefaultAudioEndpoint(eRender, eMultimedia, &def_dev)) && def_dev) {
            LPWSTR raw_def = nullptr;
            if (SUCCEEDED(def_dev->GetId(&raw_def)) && raw_def) {
                default_id = raw_def;
                ::CoTaskMemFree(raw_def);
            }
            def_dev->Release();
        }

        IMMDeviceCollection* collection = nullptr;
        if (SUCCEEDED(enumerator->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &collection)) &&
            collection) {
            UINT count = 0;
            collection->GetCount(&count);
            for (UINT i = 0; i < count; ++i) {
                IMMDevice* dev = nullptr;
                if (FAILED(collection->Item(i, &dev)) || !dev) continue;
                IPropertyStore* props = nullptr;
                if (SUCCEEDED(dev->OpenPropertyStore(STGM_READ, &props)) && props) {
                    PROPVARIANT pv;
                    PropVariantInit(&pv);
                    if (SUCCEEDED(props->GetValue(PKEY_Device_FriendlyName, &pv)) &&
                        pv.vt == VT_LPWSTR && pv.pwszVal) {
                        if (std::wcsstr(pv.pwszVal, kDefaultEndpointFriendlyName) != nullptr) {
                            LPWSTR id = nullptr;
                            if (SUCCEEDED(dev->GetId(&id)) && id) {
                                match.found = true;
                                match.endpoint_id = id;
                                match.friendly_name = pv.pwszVal;
                                match.is_default_output = (match.endpoint_id == default_id);
                                ::CoTaskMemFree(id);
                            }
                        }
                    }
                    PropVariantClear(&pv);
                    props->Release();
                }
                dev->Release();
                if (match.found) break;
            }
            collection->Release();
        }
        enumerator->Release();
        return match;
    }

    /// Opens WASAPI loopback strictly on the matched Haus Audio virtual render endpoint.
    bool open_haus_virtual_loopback(uint32_t& out_sample_rate, uint16_t& out_channels) noexcept {
        close_wasapi();
        const auto match = find_haus_virtual_endpoint();
        if (!match.found || match.endpoint_id.empty()) return false;

        IMMDeviceEnumerator* enumerator = nullptr;
        if (FAILED(::CoCreateInstance(
                __uuidof(MMDeviceEnumerator),
                nullptr,
                CLSCTX_ALL,
                __uuidof(IMMDeviceEnumerator),
                reinterpret_cast<void**>(&enumerator)
            )) ||
            !enumerator) {
            return false;
        }

        IMMDevice* dev = nullptr;
        HRESULT hr = enumerator->GetDevice(match.endpoint_id.c_str(), &dev);
        enumerator->Release();
        if (FAILED(hr) || !dev) return false;

        hr = dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(&audio_client_));
        dev->Release();
        if (FAILED(hr) || !audio_client_) return false;

        WAVEFORMATEX* mix = nullptr;
        hr = audio_client_->GetMixFormat(&mix);
        if (FAILED(hr) || !mix) {
            close_wasapi();
            return false;
        }

        out_sample_rate = mix->nSamplesPerSec;
        out_channels = mix->nChannels;
        hr = audio_client_->Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            200000, // 20ms buffer
            0,
            mix,
            nullptr
        );
        ::CoTaskMemFree(mix);
        if (FAILED(hr)) {
            close_wasapi();
            return false;
        }

        hr = audio_client_->GetService(
            __uuidof(IAudioCaptureClient),
            reinterpret_cast<void**>(&capture_client_)
        );
        if (FAILED(hr) || !capture_client_) {
            close_wasapi();
            return false;
        }
        if (FAILED(audio_client_->Start())) {
            close_wasapi();
            return false;
        }
        return true;
    }

    /// Queries real-time WASAPI presentation timing using IAudioClient, IAudioClock/IAudioClock2,
    /// and QueryPerformanceCounter (never claims zero latency when queries fail).
    WasapiPresentationTimingSnapshot query_presentation_timing(uint32_t sample_rate_hz) noexcept {
        WasapiPresentationTimingSnapshot snap{};
        if (!audio_client_ || sample_rate_hz == 0) return snap;
        snap.sample_rate = sample_rate_hz;

        LARGE_INTEGER qpc_now{};
        LARGE_INTEGER qpc_freq{};
        ::QueryPerformanceCounter(&qpc_now);
        ::QueryPerformanceFrequency(&qpc_freq);
        snap.qpc_now_ticks = static_cast<uint64_t>(qpc_now.QuadPart);
        snap.qpc_frequency_hz = static_cast<uint64_t>(qpc_freq.QuadPart);

        REFERENCE_TIME stream_lat_100ns = 0;
        if (SUCCEEDED(audio_client_->GetStreamLatency(&stream_lat_100ns)) && stream_lat_100ns >= 0) {
            snap.stream_latency_ms = static_cast<double>(stream_lat_100ns) / 10000.0;
        }

        UINT32 buf_frames = 0;
        UINT32 pad_frames = 0;
        if (SUCCEEDED(audio_client_->GetBufferSize(&buf_frames))) {
            snap.buffer_frames = buf_frames;
        }
        if (SUCCEEDED(audio_client_->GetCurrentPadding(&pad_frames))) {
            snap.padding_frames = pad_frames;
            snap.buffer_queue_ms = (static_cast<double>(pad_frames) / static_cast<double>(sample_rate_hz)) * 1000.0;
        }

        IAudioClock* clock = nullptr;
        if (SUCCEEDED(audio_client_->GetService(__uuidof(IAudioClock), reinterpret_cast<void**>(&clock))) && clock) {
            UINT64 freq = 0;
            UINT64 pos = 0;
            UINT64 qpc = 0;
            if (SUCCEEDED(clock->GetFrequency(&freq)) && SUCCEEDED(clock->GetPosition(&pos, &qpc))) {
                snap.audio_clock_frequency = freq;
                snap.audio_clock_position = pos;
                snap.qpc_100ns = qpc;
            }
            IAudioClock2* clock2 = nullptr;
            if (SUCCEEDED(clock->QueryInterface(__uuidof(IAudioClock2), reinterpret_cast<void**>(&clock2))) && clock2) {
                UINT64 dev_pos = 0;
                UINT64 dev_qpc = 0;
                if (SUCCEEDED(clock2->GetDevicePosition(&dev_pos, &dev_qpc))) {
                    snap.device_position = dev_pos;
                    snap.has_device_position = true;
                }
                clock2->Release();
            }
            clock->Release();
        }

        snap.total_reported_latency_ms = snap.stream_latency_ms + snap.buffer_queue_ms;
        snap.valid = snap.buffer_frames > 0 || snap.stream_latency_ms > 0.0;
        return snap;
    }

    bool open_wave_rt_pipe(uint32_t timeout_ms = 2000) noexcept {
        if (!::WaitNamedPipeW(kControlPipeName, timeout_ms)) return false;
        pipe_ = ::CreateFileW(
            kControlPipeName, GENERIC_READ, 0, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr
        );
        return pipe_ != INVALID_HANDLE_VALUE;
    }

    uint32_t read_pipe_packet(WaveRtCyclicPacketHeader& hdr, std::vector<float>& samples) noexcept {
        if (pipe_ == INVALID_HANDLE_VALUE) return 0;
        DWORD got = 0;
        if (!::ReadFile(pipe_, &hdr, sizeof(hdr), &got, nullptr) || got != sizeof(hdr)) return 0;
        if (hdr.magic != 0x48575254u || hdr.channels == 0 || hdr.channels > kMaxSupportedChannels) return 0;
        const size_t sample_count = static_cast<size_t>(hdr.frame_count) * hdr.channels;
        const size_t payload_bytes = sample_count * (hdr.bits_per_sample / 8u);
        samples.resize(sample_count);
        DWORD body_got = 0;
        if (hdr.bits_per_sample == 32) {
            if (!::ReadFile(pipe_, samples.data(), static_cast<DWORD>(payload_bytes), &body_got, nullptr)) return 0;
        }
        return hdr.frame_count;
    }

    void close_wasapi() noexcept {
        if (audio_client_) {
            audio_client_->Stop();
        }
        if (capture_client_) {
            capture_client_->Release();
            capture_client_ = nullptr;
        }
        if (audio_client_) {
            audio_client_->Release();
            audio_client_ = nullptr;
        }
    }

    void close() noexcept {
        close_wasapi();
        if (pipe_ != INVALID_HANDLE_VALUE) {
            ::CloseHandle(pipe_);
            pipe_ = INVALID_HANDLE_VALUE;
        }
    }

    ~WasapiHausEndpointBridge() { close(); }

  private:
    HANDLE pipe_{INVALID_HANDLE_VALUE};
    IAudioClient* audio_client_{nullptr};
    IAudioCaptureClient* capture_client_{nullptr};
};

} // namespace haus::win::wavert
#endif

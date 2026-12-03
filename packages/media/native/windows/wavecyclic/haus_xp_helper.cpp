// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
/*
 * Haus Audio Legacy Service Helper (`haus-audio-xp-helper.exe`)
 * Target: Windows XP SP3 / Server 2003 (x86 IA-32 & x64 AMD64) and Vista/7 minimal hosts.
 * Captures from WaveCyclic/WinMM virtual device and streams framed PCM to a Haus Hub over TCP.
 * Uses only msvcrt, ws2_32, winmm, shell32, user32 (zero Chromium/Node/WinRT runtime dependencies).
 */
#include <stdint.h>
#include <string.h>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <mmsystem.h>
#include <shellapi.h>
#include <winsock2.h>
#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "winmm.lib")
#pragma comment(lib, "shell32.lib")

namespace haus_xp {

struct XpBridgeConfig {
    char hub_ipv4[64];
    uint16_t hub_port;
    uint32_t sample_rate;
    uint16_t channels;
};

struct XpTrayState {
    NOTIFYICONDATAW nid{};
    HWAVEIN wave_in{nullptr};
    SOCKET hub_sock{INVALID_SOCKET};
    volatile LONG running{1};
};

inline int send_all(SOCKET sock, const char* buf, int len) {
    int sent = 0;
    while (sent < len) {
        int n = ::send(sock, buf + sent, len - sent, 0);
        if (n <= 0) return -1;
        sent += n;
    }
    return sent;
}

inline SOCKET connect_hub(const XpBridgeConfig& cfg) {
    WSADATA wsa{};
    if (::WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return INVALID_SOCKET;
    SOCKET s = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return INVALID_SOCKET;
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = ::htons(cfg.hub_port);
    addr.sin_addr.s_addr = ::inet_addr(cfg.hub_ipv4);
    if (addr.sin_addr.s_addr == INADDR_NONE ||
        ::connect(s, reinterpret_cast<const sockaddr*>(&addr), sizeof(addr)) != 0) {
        ::closesocket(s);
        return INVALID_SOCKET;
    }
    return s;
}

inline UINT find_haus_wave_in_device_id() {
    const UINT count = ::waveInGetNumDevs();
    for (UINT i = 0; i < count; ++i) {
        WAVEINCAPSW caps{};
        if (::waveInGetDevCapsW(i, &caps, sizeof(caps)) == MMSYSERR_NOERROR) {
            if (::wcsstr(caps.szPname, L"Haus Audio") != nullptr) {
                return i;
            }
        }
    }
    return static_cast<UINT>(-1);
}

struct WinMmTimingEstimate {
    bool valid{false};
    uint32_t sample_position{0};
    uint32_t wall_time_ms{0};
    double estimated_buffer_latency_ms{0.0};
    bool lower_confidence{true};
};

/// Lower-confidence timing estimate for legacy Windows XP/Vista/7 WaveCyclic/WinMM hosts.
inline WinMmTimingEstimate query_winmm_timing_estimate(
    HWAVEOUT wave_out,
    uint32_t sample_rate_hz,
    uint32_t queued_frames
) {
    WinMmTimingEstimate est{};
    est.lower_confidence = true;
    if (!wave_out || sample_rate_hz == 0) return est;
    MMTIME mm{};
    mm.wType = TIME_SAMPLES;
    if (::waveOutGetPosition(wave_out, &mm, sizeof(mm)) == MMSYSERR_NOERROR && mm.wType == TIME_SAMPLES) {
        est.valid = true;
        est.sample_position = mm.u.sample;
        est.wall_time_ms = ::timeGetTime();
        est.estimated_buffer_latency_ms =
            (static_cast<double>(queued_frames) / static_cast<double>(sample_rate_hz)) * 1000.0;
    }
    return est;
}

inline int run_winmm_stream_loop(const XpBridgeConfig& cfg, XpTrayState& state) {
    const UINT haus_dev_id = find_haus_wave_in_device_id();
    if (haus_dev_id == static_cast<UINT>(-1)) {
        // Never silently capture physical microphone via WAVE_MAPPER when virtual driver is absent.
        return 4;
    }

    WAVEFORMATEX wfx{};
    wfx.wFormatTag = WAVE_FORMAT_PCM;
    wfx.nChannels = cfg.channels;
    wfx.nSamplesPerSec = cfg.sample_rate;
    wfx.wBitsPerSample = 16;
    wfx.nBlockAlign = static_cast<WORD>(wfx.nChannels * (wfx.wBitsPerSample / 8));
    wfx.nAvgBytesPerSec = wfx.nSamplesPerSec * wfx.nBlockAlign;

    if (::waveInOpen(&state.wave_in, haus_dev_id, &wfx, 0, 0, CALLBACK_NULL) != MMSYSERR_NOERROR) {
        return 3;
    }

    constexpr int kNumBuffers = 4;
    const DWORD bytes_per_buf = (cfg.sample_rate / 50u) * wfx.nBlockAlign; // 20ms chunks
    WAVEHDR headers[kNumBuffers]{};
    char raw_pool[kNumBuffers * 16384]{};

    for (int i = 0; i < kNumBuffers; ++i) {
        headers[i].lpData = raw_pool + i * 16384;
        headers[i].dwBufferLength = bytes_per_buf < 16384 ? bytes_per_buf : 16384;
        ::waveInPrepareHeader(state.wave_in, &headers[i], sizeof(WAVEHDR));
        ::waveInAddBuffer(state.wave_in, &headers[i], sizeof(WAVEHDR));
    }
    ::waveInStart(state.wave_in);

    while (::InterlockedCompareExchange(&state.running, 1, 1) == 1) {
        bool any = false;
        for (int i = 0; i < kNumBuffers; ++i) {
            if (headers[i].dwFlags & WHDR_DONE) {
                any = true;
                uint32_t packet_len = static_cast<uint32_t>(headers[i].dwBytesRecorded);
                if (state.hub_sock != INVALID_SOCKET && packet_len > 0) {
                    send_all(state.hub_sock, reinterpret_cast<const char*>(&packet_len), 4);
                    send_all(state.hub_sock, headers[i].lpData, static_cast<int>(packet_len));
                }
                headers[i].dwFlags &= ~WHDR_DONE;
                ::waveInAddBuffer(state.wave_in, &headers[i], sizeof(WAVEHDR));
            }
        }
        if (!any) ::Sleep(5);
    }

    ::waveInStop(state.wave_in);
    ::waveInReset(state.wave_in);
    for (int i = 0; i < kNumBuffers; ++i) {
        ::waveInUnprepareHeader(state.wave_in, &headers[i], sizeof(WAVEHDR));
    }
    ::waveInClose(state.wave_in);
    state.wave_in = nullptr;
    return 0;
}

} // namespace haus_xp
#endif

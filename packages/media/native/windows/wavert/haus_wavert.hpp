// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
/*
 * Haus Audio — Windows PortCls WaveRT Virtual Audio Adapter Specification & Header
 * Targets: Windows Vista, 7, 8, 8.1, 10, 11 (x86 / AMD64 / ARM64; ARM32 Windows 10 IoT).
 * Built separately with Microsoft WDK (portcls.sys + ks.sys) and signed via EV/WHQL attestation
 * so Driver Signature Enforcement and Secure Boot remain strictly enabled.
 */
#pragma once

#include <stdint.h>

namespace haus::win::wavert {

constexpr wchar_t kControlPipeName[] = L"\\\\.\\pipe\\HausAudioWaveRTV1";
constexpr wchar_t kDefaultEndpointFriendlyName[] = L"Haus Audio";
constexpr uint32_t kSupportedSampleRates[] = {44100, 48000, 88200, 96000, 192000};
constexpr uint32_t kMaxSupportedChannels = 12; // Up to 7.1.4 (KSAUDIO_SPEAKER_7POINT1_SURROUND + Top)

struct WaveRtCyclicPacketHeader {
    uint32_t magic; // 0x48575254 ("HWRT")
    uint32_t sample_rate;
    uint16_t channels;
    uint16_t bits_per_sample;
    uint32_t frame_count;
    uint64_t qpc_timestamp_100ns;
};

} // namespace haus::win::wavert

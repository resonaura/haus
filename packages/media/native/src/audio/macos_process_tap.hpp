// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#pragma once

#include <cstdint>
#include <string>

namespace haus::audio {

/**
 * Direct macOS CoreAudio Process/Device Tap capture (macOS 14.2+).
 * Taps the playback mix destined for `target_uid` (or global system mixdown when empty)
 * excluding Haus's own processes, without opening any microphone stream (`ma_device_type_capture`),
 * without microphone permission, and without Voice Isolation / AEC / AGC processing.
 *
 * Returns 0 on clean EOF shutdown, 3 on unavailable/permission denied, or -1 if unsupported on this OS version.
 */
int capture_macos_process_tap(
    const std::string& target_uid,
    int out_fd,
    uint32_t requested_rate,
    uint32_t requested_channels
);

} // namespace haus::audio

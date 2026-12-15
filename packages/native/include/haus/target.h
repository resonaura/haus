/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Build target configuration. Headers whose table sizes depend on the target include this first:
 * on ESP-IDF the CONFIG_IDF_TARGET_* macros live in sdkconfig.h, which is not on the command
 * line. Every translation unit must see them before a capacity is chosen, or the firmware and
 * the native core would disagree on the layout of the same struct.
 */

#pragma once

#if defined(ESP_PLATFORM)
#include "sdkconfig.h"
#endif

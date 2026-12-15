/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Host profile of the local device registry (Phase 78 §5.4): hubs size it at runtime. Same
 * algorithms as the embedded build (haus/protocols.hpp). The table is allocated once and never
 * grows afterwards.
 */

#pragma once

#include "haus/protocols.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace haus::protocols {

/** Field names follow haus_local_registry_t. At least one slot. */
struct HostRegistry {
    explicit HostRegistry(std::size_t slots) : slots(std::max<std::size_t>(slots, 1U)) {}

    std::vector<haus_local_device_t> slots;
    std::uint32_t count = 0U;
};

static_assert(Registry<haus_local_registry_t> && Registry<HostRegistry>);

} // namespace haus::protocols

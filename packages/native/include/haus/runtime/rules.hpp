/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include "haus/automation.hpp"
#include "haus/runtime/store.hpp"

namespace haus::hub_detail {

// The authenticated domain key is the external identity. Keep the canonical v1
// value, including the compact engine ID, in the same atomic append. Old numeric
// records retain their auto:<id> keys. No per-rule strings in the runtime arena.
struct RuleKey {
    char key[HAUS_DOMAIN_MAX_KEY + 1U]{};
    std::uint32_t id{};
    std::uint64_t seq{};

    bool external() const { return std::strncmp(key, "ext:", 4U) == 0; }

    bool resolve(const haus_hub_t &hub, std::uint32_t numeric, std::string_view alias = {}) {
        if (numeric) makeIdKey(key, "auto:", numeric);
        else {
            if (!hub.store.mounted || alias.empty() || alias.size() > HAUS_DOMAIN_MAX_KEY - 4U ||
                alias == "history" || alias == "events" || alias == "cancel") return false;
            bool distinct = false;
            for (const char c : alias) {
                if (c >= '0' && c <= '9') continue;
                if (!(c == '-' || c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'))) return false;
                distinct = true;
            }
            if (!distinct) return false;
            std::memcpy(key, "ext:", 4U);
            std::memcpy(key + 4U, alias.data(), alias.size());
        }
        id = numeric;
        if (hub.store.mounted) {
            std::array<std::uint8_t, hub_codec::kMaxRuleEncoded> bytes{};
            std::size_t len{};
            const auto err = haus_domain_get(&hub.store, HAUS_REC_AUTOMATION, key, bytes.data(), bytes.size(), &len, &seq);
            if (err == HAUS_STORE_OK) {
                if (len < 12U) return false;
                id = wire::get32(bytes, 4U);
                return id && (!numeric || numeric == id);
            }
            if (err != HAUS_STORE_ERR_NOT_FOUND) return false;
        }
        const auto used = [&](std::uint32_t candidate) {
            for (const auto &r : hub.automations.rules)
                if (r.in_use && r.rule_id == candidate) return true;
            return false;
        };
        if (numeric) return !hub.store.mounted || !used(numeric);
        // Allocate once, never hash or truncate an arbitrary public ID.
        id = kScheduleRuleBit - 1U;
        while (used(id)) --id;
        return true;
    }
};

inline bool saveRule(haus_hub_t &hub, const haus_rule_t &rule, RuleKey &address) {
    if (address.id != rule.rule_id || (rule.rule_id & kScheduleRuleBit)) return false;
    std::array<std::uint8_t, hub_codec::kMaxRuleEncoded> enc{};
    const std::size_t n = hub_codec::encodeRule(rule, enc);
    if (!n) return false;
    const bool saved = automation::registerRule(hub.automations, rule, [&]() {
        return !hub.store.mounted || haus_domain_put(&hub.store, HAUS_REC_AUTOMATION, address.key,
                                                     enc.data(), n, false, &address.seq) == HAUS_STORE_OK;
    });
    if (saved) hub.auto_index_dirty = true;
    return saved;
}

inline bool removeRule(haus_hub_t &hub, const RuleKey &address) {
    if (!address.id || (address.id & kScheduleRuleBit)) return false;
    if (hub.store.mounted && haus_domain_delete(&hub.store, HAUS_REC_AUTOMATION, address.key, nullptr) != HAUS_STORE_OK)
        return false;
    if (hub.store.mounted) {
        char key[24];
        makeIdKey(key, "rule-name:", address.id);
        (void)haus_domain_delete(&hub.store, HAUS_REC_PREFERENCES, key, nullptr);
    }
    if (!haus_auto_unregister_rule(&hub.automations, address.id)) return false;
    hub.auto_index_dirty = true;
    maybeFreeAutoIndex(hub);
    return true;
}
} // namespace haus::hub_detail

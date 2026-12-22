/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESPHome peer slot, per-entity binding, and FoxyIR learned-button persistence (Wave 2G.2 §7).
 */

#pragma once

#include "haus/matter/caps.hpp"
#include "haus/net/esphome.h"
#include "haus/runtime/alloc.hpp"
#include "haus/runtime/hub.hpp"
#include "haus/wire/le.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace haus::hub_detail {

inline constexpr std::size_t kEspPeerRecBytes = 84U;
inline constexpr std::size_t kEspCredRecBytes = 65U;
inline constexpr std::size_t kEspBindRecBytes = 72U;
inline constexpr std::size_t kIrBtnRecBytes = 112U;

inline haus_hub_esphome_slot_t *ensureEsphomePeers(haus_hub_t &h) {
    if (h.esphome_peers == nullptr)
        h.esphome_peers = static_cast<haus_hub_esphome_slot_t *>(
            std::calloc(HAUS_HUB_MAX_ESPHOME_PEERS, sizeof(haus_hub_esphome_slot_t)));
    return h.esphome_peers;
}

inline void maybeFreeEsphomePeers(haus_hub_t &h) {
    if (h.esphome_peers == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i)
        if (h.esphome_peers[i].in_use) return;
    crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(h.esphome_peers),
                                            HAUS_HUB_MAX_ESPHOME_PEERS * sizeof(haus_hub_esphome_slot_t)));
    std::free(h.esphome_peers);
    h.esphome_peers = nullptr;
}

inline haus_ir_button_t *ensureIrButtons(haus_hub_t &h) {
    if (h.ir_buttons == nullptr)
        h.ir_buttons = static_cast<haus_ir_button_t *>(std::calloc(HAUS_HUB_MAX_IR_BUTTONS, sizeof(haus_ir_button_t)));
    return h.ir_buttons;
}

inline void maybeFreeIrButtons(haus_hub_t &h) {
    if (h.ir_buttons == nullptr) return;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_IR_BUTTONS; ++i)
        if (h.ir_buttons[i].in_use) return;
    std::free(h.ir_buttons);
    h.ir_buttons = nullptr;
}

inline std::int32_t stageDirectIrCode(haus_hub_t &h, const char *code) {
    if (!haus_esphome_valid_ir_code(code)) return 0;
    if (h.ir_tx_ring == nullptr) {
        h.ir_tx_ring = static_cast<haus_ir_tx_ring_t *>(std::calloc(1U, sizeof(haus_ir_tx_ring_t)));
        if (h.ir_tx_ring == nullptr) return 0;
    }
    // Avoid overwriting a ring slot still referenced by a queued/executing irreversible IR action.
    for (std::uint8_t tried = 0U; tried < HAUS_ESPHOME_IR_TX_RING; ++tried) {
        const std::uint8_t idx = h.ir_tx_ring->next_slot++ % HAUS_ESPHOME_IR_TX_RING;
        const std::int32_t slotArg = -static_cast<std::int32_t>(idx + 1U);
        bool busy = false;
        if (h.exec != nullptr) {
            for (const auto &a : h.exec->actions) {
                if (a.in_use && a.command_id == HAUS_CMD_IR_TRANSMIT && a.arg_i32 == slotArg &&
                    (a.state == HAUS_ACT_QUEUED || a.state == HAUS_ACT_ACCEPTED || a.state == HAUS_ACT_EXECUTING)) {
                    busy = true;
                    break;
                }
            }
        }
        if (busy) continue;
        copyStr(h.ir_tx_ring->codes[idx], sizeof h.ir_tx_ring->codes[idx], code);
        return slotArg;
    }
    return 0;
}

inline bool resolveIrCodeForCommand(const haus_hub_t &h, std::uint32_t devId, std::int32_t arg, char out[HAUS_ESPHOME_IR_CODE_MAX]) {
    std::memset(out, 0, HAUS_ESPHOME_IR_CODE_MAX);
    if (arg < 0) {
        const std::int32_t idx = -(arg + 1);
        if (h.ir_tx_ring == nullptr || idx < 0 || idx >= static_cast<std::int32_t>(HAUS_ESPHOME_IR_TX_RING)) return false;
        if (!haus_esphome_valid_ir_code(h.ir_tx_ring->codes[idx])) return false;
        copyStr(out, HAUS_ESPHOME_IR_CODE_MAX, h.ir_tx_ring->codes[idx]);
        return true;
    }
    if (arg <= 0 || h.ir_buttons == nullptr) return false;
    const auto bid = static_cast<std::uint32_t>(arg);
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_IR_BUTTONS; ++i) {
        const auto &b = h.ir_buttons[i];
        if (b.in_use && b.button_id == bid && (b.device_id == 0U || b.device_id == devId)) {
            copyStr(out, HAUS_ESPHOME_IR_CODE_MAX, b.code);
            return haus_esphome_valid_ir_code(out);
        }
    }
    return false;
}

inline bool hasFoxyIrNode(const haus_hub_t &h) {
    if (h.esphome_peers == nullptr) return false;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i)
        if (h.esphome_peers[i].in_use && h.esphome_peers[i].is_foxyir) return true;
    return false;
}

inline int findEsphomePeerByMac(const haus_hub_t &h, const char *mac) {
    if (h.esphome_peers == nullptr || mac == nullptr || mac[0] == '\0') return -1;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i)
        if (h.esphome_peers[i].in_use && std::strcmp(h.esphome_peers[i].mac, mac) == 0) return static_cast<int>(i);
    return -1;
}

inline int findEsphomePeerIndex(const haus_hub_t &h, std::uint32_t devId) {
    const auto *m = findMetaConst(h, devId);
    if (m == nullptr || m->esphome_binding == nullptr || h.esphome_peers == nullptr) return -1;
    const std::uint8_t idx = m->esphome_binding->peer_idx;
    if (idx < HAUS_HUB_MAX_ESPHOME_PEERS && h.esphome_peers[idx].in_use &&
        std::strcmp(h.esphome_peers[idx].mac, m->esphome_binding->peer_mac) == 0)
        return static_cast<int>(idx);
    return findEsphomePeerByMac(h, m->esphome_binding->peer_mac);
}

inline void setEsphomePeerPushHealth(haus_hub_t &h, std::size_t peerIdx, bool healthy) {
    for (const auto &d : h.devices.slots) {
        if (d.in_use == 0U || d.proto != HAUS_PROTO_ESPHOME) continue;
        if (findEsphomePeerIndex(h, d.device_id) == static_cast<int>(peerIdx))
            haus_poll_set_push_health(&h.sched, d.device_id, healthy);
    }
}

inline bool persistEsphomePeerSlot(haus_hub_t &h, const haus_hub_esphome_slot_t &slot) {
    if (!h.store.mounted) return true;
    std::array<std::uint8_t, kEspPeerRecBytes> rec{};
    rec[0] = 'E'; rec[1] = 'P'; rec[2] = 1U;
    rec[3] = static_cast<std::uint8_t>((slot.is_foxyir ? 1U : 0U) | (slot.has_psk ? 2U : 0U) | (slot.has_password ? 4U : 0U));
    rec[4] = slot.addr.family;
    wire::put16(rec, 6U, slot.addr.port);
    std::memcpy(rec.data() + 8U, slot.addr.bytes, 16U);
    wire::put32(rec, 24U, slot.addr.scope_id);
    std::memcpy(rec.data() + 28U, slot.name, 32U);
    std::memcpy(rec.data() + 60U, slot.mac, 24U);
    char key[32]{};
    std::snprintf(key, sizeof key, "ep:%.23s", slot.mac);
    if (haus_domain_put(&h.store, HAUS_REC_ENDPOINT, key, rec.data(), rec.size(), false, nullptr) != HAUS_STORE_OK)
        return false;
    if (slot.has_psk || slot.has_password) {
        std::array<std::uint8_t, kEspCredRecBytes> cred{};
        cred[0] = static_cast<std::uint8_t>((slot.has_psk ? 1U : 0U) | (slot.has_password ? 2U : 0U));
        if (slot.has_psk) std::memcpy(cred.data() + 1U, slot.psk, 32U);
        if (slot.has_password) std::memcpy(cred.data() + 33U, slot.password, 32U);
        std::snprintf(key, sizeof key, "esp_p:%.23s", slot.mac);
        const bool ok = haus_domain_put(&h.store, HAUS_REC_CREDENTIAL, key, cred.data(), cred.size(), true, nullptr) == HAUS_STORE_OK;
        crypto::zeroize(cred);
        return ok;
    }
    return true;
}

inline int storeEsphomePeerImpl(haus_hub_t &h, const char *mac, const char *name, const haus_net_addr_t &addr,
                                const std::uint8_t *psk32, const char *password, bool isFoxyir) {
    if (!mac || !mac[0]) return -1;
    auto *peers = ensureEsphomePeers(h);
    if (!peers) return -1;
    int idx = findEsphomePeerByMac(h, mac);
    if (idx < 0)
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i)
            if (!peers[i].in_use) { idx = static_cast<int>(i); break; }
    if (idx < 0) return -1;
    auto &slot = peers[idx];
    slot.in_use = true;
    slot.addr = addr;
    copyStr(slot.mac, sizeof slot.mac, mac);
    copyStr(slot.name, sizeof slot.name, name && name[0] ? name : mac);
    slot.is_foxyir = isFoxyir;
    slot.has_psk = psk32 != nullptr;
    if (psk32) std::memcpy(slot.psk, psk32, 32U);
    else std::memset(slot.psk, 0, sizeof slot.psk);
    slot.has_password = password != nullptr && password[0] != '\0';
    copyStr(slot.password, sizeof slot.password, slot.has_password ? password : "");
    if (slot.backoff_ms == 0U) slot.backoff_ms = 2000U;
    return persistEsphomePeerSlot(h, slot) ? idx : -1;
}

inline bool storeEsphomeBindingImpl(haus_hub_t &h, std::uint32_t devId, const haus_esphome_dev_binding_t &b) {
    auto *meta = findMeta(h, devId);
    if (!meta) return false;
    if (meta->esphome_binding == nullptr) {
        meta->esphome_binding = static_cast<haus_esphome_dev_binding_t *>(std::calloc(1U, sizeof(haus_esphome_dev_binding_t)));
        if (!meta->esphome_binding) return false;
    }
    *meta->esphome_binding = b;
    if (!h.store.mounted) return true;
    std::array<std::uint8_t, kEspBindRecBytes> rec{};
    rec[0] = 'E'; rec[1] = 'S'; rec[2] = 1U;
    rec[3] = b.entity_kind;
    rec[4] = b.is_foxyir ? 1U : 0U;
    wire::put32(rec, 8U, b.entity_key);
    wire::put32(rec, 12U, b.cap_mask);
    std::memcpy(rec.data() + 16U, b.object_id, 32U);
    std::memcpy(rec.data() + 48U, b.peer_mac, 24U);
    char key[24]{};
    makeIdKey(key, "esp:", devId);
    return haus_domain_put(&h.store, HAUS_REC_ENDPOINT, key, rec.data(), rec.size(), false, nullptr) == HAUS_STORE_OK;
}

inline bool irButtonUpsertImpl(haus_hub_t &h, std::uint32_t btnId, std::uint32_t devId, const char *name,
                               const char *code, std::uint32_t *outId) {
    if (!haus_esphome_valid_ir_code(code)) return false;
    auto *btns = ensureIrButtons(h);
    if (!btns) return false;
    if (btnId == 0U) {
        std::uint32_t maxId = 0U;
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_IR_BUTTONS; ++i)
            if (btns[i].in_use && btns[i].button_id > maxId) maxId = btns[i].button_id;
        btnId = maxId + 1U;
    }
    haus_ir_button_t *slot = nullptr;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_IR_BUTTONS; ++i) {
        if (btns[i].in_use && btns[i].button_id == btnId) { slot = &btns[i]; break; }
        if (!btns[i].in_use && slot == nullptr) slot = &btns[i];
    }
    if (!slot) return false;
    slot->in_use = true;
    slot->button_id = btnId;
    slot->device_id = devId;
    copyStr(slot->name, sizeof slot->name, name && name[0] ? name : "IR Button");
    copyStr(slot->code, sizeof slot->code, code);
    if (h.store.mounted) {
        std::array<std::uint8_t, kIrBtnRecBytes> rec{};
        rec[0] = 'I'; rec[1] = 'R'; rec[2] = 1U;
        wire::put32(rec, 4U, slot->button_id);
        wire::put32(rec, 8U, slot->device_id);
        std::memcpy(rec.data() + 12U, slot->name, 32U);
        std::memcpy(rec.data() + 44U, slot->code, HAUS_ESPHOME_IR_CODE_MAX);
        char key[24]{};
        makeIdKey(key, "ir:", btnId);
        if (haus_domain_put(&h.store, HAUS_REC_ENDPOINT, key, rec.data(), rec.size(), false, nullptr) != HAUS_STORE_OK)
            return false;
    }
    if (outId) *outId = btnId;
    return true;
}

inline bool irButtonDeleteImpl(haus_hub_t &h, std::uint32_t btnId) {
    if (btnId == 0U || h.ir_buttons == nullptr) return false;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_IR_BUTTONS; ++i) {
        if (h.ir_buttons[i].in_use && h.ir_buttons[i].button_id == btnId) {
            if (h.store.mounted) {
                char key[24]{};
                makeIdKey(key, "ir:", btnId);
                if (haus_domain_delete(&h.store, HAUS_REC_ENDPOINT, key, nullptr) != HAUS_STORE_OK) return false;
            }
            std::memset(&h.ir_buttons[i], 0, sizeof h.ir_buttons[i]);
            maybeFreeIrButtons(h);
            return true;
        }
    }
    return false;
}

inline bool restoreEsphomeState(haus_hub_t &h) {
    if (!h.store.mounted) return true;
    bool ok = true;
    if (haus_domain_scan(
            &h.store, HAUS_REC_ENDPOINT,
            [](void *ctx, haus_record_kind_t, const char *key, uint64_t, bool tomb, const uint8_t *val, size_t len) -> bool {
                auto &hub = *static_cast<haus_hub_t *>(ctx);
                if (tomb || key == nullptr) return true;
                const std::span<const std::uint8_t> in(val, len);
                if (std::strncmp(key, "ep:", 3U) == 0 && len == kEspPeerRecBytes && val[0] == 'E' && val[1] == 'P' && val[2] == 1U) {
                    auto *peers = ensureEsphomePeers(hub);
                    if (!peers) return false;
                    for (std::size_t i = 0U; i < HAUS_HUB_MAX_ESPHOME_PEERS; ++i) {
                        if (peers[i].in_use) continue;
                        auto &s = peers[i];
                        s.in_use = true;
                        s.is_foxyir = (val[3] & 1U) != 0U;
                        s.has_psk = (val[3] & 2U) != 0U;
                        s.has_password = (val[3] & 4U) != 0U;
                        s.addr.family = val[4];
                        s.addr.port = wire::get16(in, 6U);
                        std::memcpy(s.addr.bytes, val + 8U, 16U);
                        s.addr.scope_id = wire::get32(in, 24U);
                        std::memcpy(s.name, val + 28U, 32U); s.name[31] = '\0';
                        std::memcpy(s.mac, val + 60U, 24U); s.mac[23] = '\0';
                        s.backoff_ms = 2000U;
                        if (s.has_psk || s.has_password) {
                            char ckey[32]{};
                            std::snprintf(ckey, sizeof ckey, "esp_p:%.23s", s.mac);
                            std::array<std::uint8_t, kEspCredRecBytes> cb{};
                            std::size_t clen = 0U;
                            if (haus_domain_get(&hub.store, HAUS_REC_CREDENTIAL, ckey, cb.data(), cb.size(), &clen, nullptr) == HAUS_STORE_OK &&
                                clen == kEspCredRecBytes) {
                                s.has_psk = (cb[0] & 1U) != 0U;
                                s.has_password = (cb[0] & 2U) != 0U;
                                if (s.has_psk) std::memcpy(s.psk, cb.data() + 1U, 32U);
                                if (s.has_password) { std::memcpy(s.password, cb.data() + 33U, 32U); s.password[31] = '\0'; }
                            }
                            crypto::zeroize(cb);
                        }
                        break;
                    }
                } else if (std::strncmp(key, "ir:", 3U) == 0 && len == kIrBtnRecBytes && val[0] == 'I' && val[1] == 'R' && val[2] == 1U) {
                    auto *btns = ensureIrButtons(hub);
                    if (!btns) return false;
                    for (std::size_t i = 0U; i < HAUS_HUB_MAX_IR_BUTTONS; ++i) {
                        if (btns[i].in_use) continue;
                        btns[i].in_use = true;
                        btns[i].button_id = wire::get32(in, 4U);
                        btns[i].device_id = wire::get32(in, 8U);
                        std::memcpy(btns[i].name, val + 12U, 32U); btns[i].name[31] = '\0';
                        std::memcpy(btns[i].code, val + 44U, HAUS_ESPHOME_IR_CODE_MAX); btns[i].code[HAUS_ESPHOME_IR_CODE_MAX - 1U] = '\0';
                        break;
                    }
                }
                return true;
            },
            &h) != HAUS_STORE_OK)
        ok = false;
    for (auto *m : h.device_meta) {
        if (!m || !m->in_use) continue;
        const auto *d = findDevice(h, m->device_id);
        if (!d || d->proto != HAUS_PROTO_ESPHOME) continue;
        char key[24]{};
        makeIdKey(key, "esp:", m->device_id);
        std::array<std::uint8_t, kEspBindRecBytes> rec{};
        std::size_t rlen = 0U;
        if (haus_domain_get(&h.store, HAUS_REC_ENDPOINT, key, rec.data(), rec.size(), &rlen, nullptr) == HAUS_STORE_OK &&
            rlen == kEspBindRecBytes && rec[0] == 'E' && rec[1] == 'S' && rec[2] == 1U) {
            if (!m->esphome_binding)
                m->esphome_binding = static_cast<haus_esphome_dev_binding_t *>(std::calloc(1U, sizeof(haus_esphome_dev_binding_t)));
            if (!m->esphome_binding) return false;
            auto &b = *m->esphome_binding;
            b.entity_kind = rec[3];
            b.is_foxyir = rec[4] != 0U;
            b.entity_key = wire::get32(rec, 8U);
            b.cap_mask = wire::get32(rec, 12U);
            std::memcpy(b.object_id, rec.data() + 16U, 32U); b.object_id[31] = '\0';
            std::memcpy(b.peer_mac, rec.data() + 48U, 24U); b.peer_mac[23] = '\0';
            const int pidx = findEsphomePeerByMac(h, b.peer_mac);
            b.peer_idx = pidx >= 0 ? static_cast<std::uint8_t>(pidx) : 0xFFU;
        }
    }
    return ok;
}

inline void cleanupEsphomeDeviceOnRemove(haus_hub_t &h, std::uint32_t devId, int peerIdx) {
    if (h.store.mounted && devId != 0U) {
        char key[24]{};
        makeIdKey(key, "esp:", devId);
        (void)haus_domain_delete(&h.store, HAUS_REC_ENDPOINT, key, nullptr);
    }
    if (peerIdx < 0 || h.esphome_peers == nullptr || !h.esphome_peers[peerIdx].in_use) return;
    for (const auto &d : h.devices.slots)
        if (d.in_use && d.proto == HAUS_PROTO_ESPHOME && findEsphomePeerIndex(h, d.device_id) == peerIdx) return;
    auto &slot = h.esphome_peers[peerIdx];
    closeEsphomeSlotSession(slot);
    if (h.store.mounted && slot.mac[0] != '\0') {
        char key[32]{};
        std::snprintf(key, sizeof key, "ep:%.23s", slot.mac);
        (void)haus_domain_delete(&h.store, HAUS_REC_ENDPOINT, key, nullptr);
        std::snprintf(key, sizeof key, "esp_p:%.23s", slot.mac);
        (void)haus_domain_delete(&h.store, HAUS_REC_CREDENTIAL, key, nullptr);
    }
    crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(&slot), sizeof slot));
    maybeFreeEsphomePeers(h);
}

} // namespace haus::hub_detail

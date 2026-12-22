/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Persistent shared HomeKit (HAP-IP) peer session pool, binding persistence, non-blocking
 * EVENT/1.0 notification pump, mDNS c#/IP-change handler, and clean wire unpairing (§5.1-§5.3).
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/net/hap/mapping.hpp"
#include "haus/platform/entropy.h"
#include "haus/runtime/alloc.hpp"
#include "haus/runtime/events.hpp"
#include "haus/runtime/hap_io.hpp"
#include "haus/runtime/hub.hpp"
#include "haus/runtime/io.hpp"
#include "haus/wire/le.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>

namespace haus::hub_detail {

inline void hapPeerRecordKey(char out[32], const char *peerId) {
    std::snprintf(out, 32U, "p:%.24s", peerId != nullptr ? peerId : "");
}

inline bool persistHapPeerSlot(haus_hub_t &h, const haus_hub_hap_slot_t &slot) {
    if (!h.store.mounted) return true;
    std::array<std::uint8_t, HAUS_HAP_RECORD_MAX + 32U> buf{};
    const std::size_t tlvLen = haus_hap_peer_encode(&slot.peer, buf.data(), HAUS_HAP_RECORD_MAX);
    if (tlvLen == 0U) return false;
    // Append compact v2 metadata footer: magic 'H','P',2,0 + addr(24B) + c#(4B) + s#(4B) + devId(4B) = 40 B?
    // Keep TLV8 exact so legacy haus_hap_peer_decode stays 100% backward-compatible on HAUS_REC_HAP_PEER!
    char key[32]{};
    hapPeerRecordKey(key, slot.peer.id);
    const bool ok =
        haus_domain_put(&h.store, HAUS_REC_HAP_PEER, key, buf.data(), tlvLen, true, nullptr) == HAUS_STORE_OK;
    // Also persist peer meta (addr + c# + s#) under HAUS_REC_ENDPOINT "hp:<peer.id>" (non-secret).
    if (ok) {
        std::array<std::uint8_t, 36> meta{};
        meta[0] = 'H';
        meta[1] = 'P';
        meta[2] = 1U;
        meta[3] = slot.addr.family;
        wire::put16(meta, 4U, slot.addr.port);
        std::memcpy(meta.data() + 6U, slot.addr.bytes, 16U);
        wire::put32(meta, 22U, slot.addr.scope_id);
        wire::put32(meta, 26U, slot.config_number);
        wire::put32(meta, 30U, slot.state_number);
        char mkey[32]{};
        std::snprintf(mkey, sizeof mkey, "hp:%.22s", slot.peer.id);
        (void)haus_domain_put(&h.store, HAUS_REC_ENDPOINT, mkey, meta.data(), meta.size(), false, nullptr);
    }
    crypto::zeroize(buf);
    return ok;
}

inline int storeHapPeerExImpl(haus_hub_t &h, std::uint32_t primaryDevId, const haus_hap_peer_t &peer,
                              const haus_net_addr_t *addr, std::uint32_t configNum, std::uint32_t stateNum) {
    auto *peers = ensureHapPeers(h);
    if (peers == nullptr) return -1;
    int idx = findHapPeerById(h, peer.id);
    if (idx < 0) {
        for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i)
            if (!peers[i].in_use) {
                idx = static_cast<int>(i);
                break;
            }
    }
    if (idx < 0) return -1;
    auto &slot = peers[idx];
    if (slot.io_busy) return -1;
    slot.in_use = true;
    if (primaryDevId != 0U) slot.device_id = primaryDevId;
    slot.peer = peer;
    if (addr != nullptr && addr->family != HAUS_ADDR_NONE) slot.addr = *addr;
    if (configNum != 0U) slot.config_number = configNum;
    if (stateNum != 0U) slot.state_number = stateNum;
    if (slot.backoff_ms == 0U) slot.backoff_ms = 2000U;
    if (!persistHapPeerSlot(h, slot)) return -1;
    return idx;
}

inline bool storeHapBindingsImpl(haus_hub_t &h, std::uint32_t devId, const haus_hap_dev_bindings_t &b) {
    auto *meta = findMeta(h, devId);
    if (meta == nullptr) return false;
    if (meta->hap_bindings == nullptr) {
        meta->hap_bindings =
            static_cast<haus_hap_dev_bindings_t *>(std::calloc(1U, sizeof(haus_hap_dev_bindings_t)));
        if (meta->hap_bindings == nullptr) return false;
    }
    *meta->hap_bindings = b;
    if (!h.store.mounted) return true;
    std::array<std::uint8_t, kHapBindRecBytes> rec{};
    rec[0] = 'H';
    rec[1] = 'B';
    rec[2] = 1U;
    rec[3] = b.count;
    rec[4] = b.category;
    rec[5] = b.peer_idx;
    rec[6] = b.flags;
    wire::put32(rec, 8U, b.cap_mask);
    for (std::size_t i = 0U; i < HAUS_HAP_MAX_BINDINGS; ++i) {
        const std::size_t off = 12U + i * 28U;
        wire::put64(rec, off, b.items[i].iid);
        wire::put64(rec, off + 8U, b.items[i].service_iid);
        wire::put32(rec, off + 16U, b.items[i].char_type);
        wire::put32(rec, off + 20U, b.items[i].service_type);
        rec[off + 24U] = b.items[i].format;
        rec[off + 25U] = b.items[i].perms;
        rec[off + 26U] = b.items[i].prop_slot;
        rec[off + 27U] = b.items[i].cap_kind;
    }
    char key[24]{};
    makeIdKey(key, "hap:", devId);
    return haus_domain_put(&h.store, HAUS_REC_ENDPOINT, key, rec.data(), rec.size(), false, nullptr) == HAUS_STORE_OK;
}

inline void setHapPeerPushHealth(haus_hub_t &h, std::size_t peerIdx, bool healthy) {
    for (const auto &d : h.devices.slots) {
        if (d.in_use == 0U || d.proto != HAUS_PROTO_HAP_IP) continue;
        if (findHapPeerIndex(h, d.device_id) == static_cast<int>(peerIdx)) {
            haus_poll_set_push_health(&h.sched, d.device_id, healthy);
        }
    }
}

inline void dispatchHapStagedEvents(haus_hub_t &h, std::size_t peerIdx, const haus_hap_staged_ev_t *evs,
                                    std::uint8_t count, std::uint64_t nowMs) {
    for (std::uint8_t e = 0U; e < count; ++e) {
        if (!evs[e].valid) continue;
        for (const auto &d : h.devices.slots) {
            if (d.in_use == 0U || d.proto != HAUS_PROTO_HAP_IP) continue;
            if (findHapPeerIndex(h, d.device_id) != static_cast<int>(peerIdx)) continue;
            const auto *m = findMetaConst(h, d.device_id);
            if (m == nullptr) continue;
            const std::uint64_t aid = m->hap_aid != 0U ? m->hap_aid : 1U;
            if (aid != evs[e].aid) continue;
            std::uint8_t propSlot = 0xFFU;
            hap_map::Binding matched{};
            matched.char_type = hap_map::kCharOn;
            matched.prop_slot = HAUS_PROP_ON_OFF;
            if (m->hap_bindings != nullptr && m->hap_bindings->count > 0U) {
                const std::uint8_t lim =
                    m->hap_bindings->count <= HAUS_HAP_MAX_BINDINGS ? m->hap_bindings->count : HAUS_HAP_MAX_BINDINGS;
                for (std::uint8_t k = 0U; k < lim; ++k) {
                    if (m->hap_bindings->items[k].iid == evs[e].iid) {
                        propSlot = m->hap_bindings->items[k].prop_slot;
                        matched.char_type = m->hap_bindings->items[k].char_type;
                        matched.prop_slot = propSlot;
                        break;
                    }
                }
            } else if ((m->hap_iid == 0U ? 10U : m->hap_iid) == evs[e].iid) {
                propSlot = HAUS_PROP_ON_OFF;
            }
            if (propSlot < HAUS_STATE_FIELDS_PER_EP) {
                std::int32_t outVal = evs[e].value;
                if (evs[e].is_raw) {
                    haus_hap_value_t rv{};
                    rv.kind = static_cast<haus_hap_value_kind_t>(evs[e].raw_kind);
                    rv.flag = evs[e].raw_flag;
                    rv.integer = evs[e].raw_int;
                    rv.text = evs[e].raw_text;
                    rv.text_len = std::strlen(evs[e].raw_text);
                    const auto conv = hap_map::hapValueToHaus(matched, rv);
                    if (!conv) break;
                    outVal = *conv;
                }
                haus_state_event_t sev{};
                sev.kind = HAUS_STATE_EV_DEVICE;
                sev.origin_kind = 2U;
                sev.property_id = propSlot;
                sev.device_id = d.device_id;
                sev.value = outVal;
                sev.event_ts_ms = nowMs;
                (void)enqueueStateEventImpl(h, sev);
                break;
            }
        }
    }
}

inline void hapStageItemCallback(void *ctx, const haus_hap_item_t *item) {
    struct StageEntry {
        std::uint64_t aid;
        std::uint64_t iid;
        std::uint32_t char_type;
        std::uint8_t prop_slot;
    };
    struct StageBuf {
        haus_hap_staged_ev_t *evs;
        std::uint8_t *count;
        const StageEntry *entries;
        std::uint8_t entry_count;
    };
    auto *sb = static_cast<StageBuf *>(ctx);
    if (sb == nullptr || item == nullptr || !item->has_value || *sb->count >= HAUS_HAP_STAGED_EV_MAX) return;
    hap_map::Binding b{};
    b.char_type = hap_map::kCharOn;
    b.prop_slot = HAUS_PROP_ON_OFF;
    if (sb->entries != nullptr) {
        for (std::uint8_t k = 0U; k < sb->entry_count; ++k) {
            if (sb->entries[k].aid == item->aid && sb->entries[k].iid == item->iid) {
                b.char_type = sb->entries[k].char_type;
                b.prop_slot = sb->entries[k].prop_slot;
                break;
            }
        }
    }
    if (b.prop_slot >= HAUS_STATE_FIELDS_PER_EP) return;
    const auto converted = hap_map::hapValueToHaus(b, item->value);
    if (!converted) return;
    auto &dst = sb->evs[(*sb->count)++];
    dst.aid = item->aid;
    dst.iid = item->iid;
    dst.value = *converted;
    dst.prop_slot = b.prop_slot;
    dst.valid = true;
}

inline std::uint32_t hapPollEventsImpl(haus_hub_t &h, std::uint64_t nowMs) {
    if (h.hap_peers == nullptr || !h.booted) return 0U;
    std::uint32_t total = 0U;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
        auto &slot = h.hap_peers[i];
        if (!slot.in_use || slot.io_busy) continue;
        if (slot.session == nullptr || !haus_hap_session_alive(slot.session)) {
            if (slot.session != nullptr) {
                closeHapSlotSession(slot);
                setHapPeerPushHealth(h, i, false);
            }
            if (slot.next_retry_ms <= nowMs && h.exec != nullptr) {
                std::uint32_t jitter = 0U;
                (void)haus_platform_entropy(reinterpret_cast<std::uint8_t *>(&jitter), sizeof jitter);
                const std::uint32_t bo = slot.backoff_ms != 0U ? slot.backoff_ms : 2000U;
                slot.next_retry_ms = nowMs + bo + (jitter % 1000U);
                slot.backoff_ms = bo < 30000U ? bo * 2U : 60000U;
                for (const auto &d : h.devices.slots) {
                    if (d.in_use != 0U && d.proto == HAUS_PROTO_HAP_IP &&
                        findHapPeerIndex(h, d.device_id) == static_cast<int>(i)) {
                        (void)enqueuePollOp(h, d.device_id, HAUS_PRIO_RECOVERY, HAUS_EXEC_OP_RECONCILE,
                                            HAUS_ACTOR_SYSTEM_RECOVERY, nowMs);
                        break;
                    }
                }
            }
            continue;
        }
        // Snapshot bindings across ALL active devices sharing this HAP peer (bridged multi-accessory safe).
        struct StageEntry {
            std::uint64_t aid;
            std::uint64_t iid;
            std::uint32_t char_type;
            std::uint8_t prop_slot;
        };
        StageEntry entries[16]{};
        std::uint8_t entryCount = 0U;
        for (const auto &d : h.devices.slots) {
            if (d.in_use == 0U || d.proto != HAUS_PROTO_HAP_IP || findHapPeerIndex(h, d.device_id) != static_cast<int>(i))
                continue;
            const auto *pm = findMetaConst(h, d.device_id);
            if (pm == nullptr || pm->hap_bindings == nullptr) continue;
            const std::uint64_t aid = pm->hap_aid == 0U ? 1U : pm->hap_aid;
            const std::uint8_t cnt = pm->hap_bindings->count <= HAUS_HAP_MAX_BINDINGS ? pm->hap_bindings->count : HAUS_HAP_MAX_BINDINGS;
            for (std::uint8_t k = 0U; k < cnt && entryCount < 16U; ++k) {
                entries[entryCount++] = {aid, pm->hap_bindings->items[k].iid, pm->hap_bindings->items[k].char_type,
                                         pm->hap_bindings->items[k].prop_slot};
            }
        }
        slot.io_busy = true;
        haus_hap_session_t *sess = slot.session;
        haus_hap_staged_ev_t staged[HAUS_HAP_STAGED_EV_MAX]{};
        std::uint8_t stagedCount = 0U;
        struct StageBuf {
            haus_hap_staged_ev_t *evs;
            std::uint8_t *count;
            const StageEntry *entries;
            std::uint8_t entry_count;
        } sbuf{staged, &stagedCount, entryCount > 0U ? entries : nullptr, entryCount};
        bool dropped = false;

        void (*const unlockFn)(void *) = h.io_unlock_fn;
        void (*const lockFn)(void *) = h.io_lock_fn;
        void *const lockCtx = h.io_lock_ctx;
        if (unlockFn != nullptr) unlockFn(lockCtx);
        haus_hap_session_set_event_cb(sess, hapStageItemCallback, &sbuf);
        for (unsigned pass = 0U; pass < 4U; ++pass) {
            haus_hap_error_t err{};
            if (haus_hap_poll_event(sess, 0U, &err)) continue;
            if (err.fault != HAUS_HAP_IDLE) dropped = true;
            break;
        }
        haus_hap_session_set_event_cb(sess, nullptr, nullptr);
        if (lockFn != nullptr) lockFn(lockCtx);

        if (!h.booted || h.hap_peers == nullptr) return total;
        auto &postSlot = h.hap_peers[i];
        if (!postSlot.in_use || postSlot.session != sess) continue;
        postSlot.io_busy = false;
        if (stagedCount > 0U) {
            dispatchHapStagedEvents(h, i, staged, stagedCount, nowMs);
            total += stagedCount;
        }
        if (postSlot.close_after_io || dropped || !haus_hap_session_alive(sess)) {
            closeHapSlotSession(postSlot);
            setHapPeerPushHealth(h, i, false);
            std::uint32_t jitter = 0U;
            (void)haus_platform_entropy(reinterpret_cast<std::uint8_t *>(&jitter), sizeof jitter);
            const std::uint32_t bo = postSlot.backoff_ms != 0U ? postSlot.backoff_ms : 2000U;
            postSlot.next_retry_ms = nowMs + bo + (jitter % 500U);
            postSlot.backoff_ms = bo < 30000U ? bo * 2U : 60000U;
        }
    }
    return total;
}

inline void onHapAdvertImpl(haus_hub_t &h, const haus_hap_advert_t &ad, const haus_net_addr_t &addr, const char *name,
                            std::uint64_t nowMs) {
    if (ad.id[0] == '\0' || addr.family == HAUS_ADDR_NONE || addr.port == 0U) return;
    if (h.hap_disc == nullptr)
        h.hap_disc = static_cast<haus_hap_disc_cache_t *>(std::calloc(1U, sizeof(haus_hap_disc_cache_t)));
    if (h.hap_disc != nullptr) {
        haus_hap_disc_entry_t *slot = nullptr;
        for (auto &e : h.hap_disc->entries) {
            if (e.in_use && std::strcmp(e.advert.id, ad.id) == 0) {
                slot = &e;
                break;
            }
            if (!e.in_use || (nowMs > e.seen_ms && nowMs - e.seen_ms > 120000ULL)) {
                if (slot == nullptr) slot = &e;
            }
        }
        if (slot == nullptr) slot = &h.hap_disc->entries[0];
        slot->in_use = true;
        slot->seen_ms = nowMs;
        slot->addr = addr;
        slot->advert = ad;
        copyStr(slot->name, sizeof slot->name, name != nullptr ? name : ad.id);
    }
    const int peerIdx = findHapPeerById(h, ad.id);
    if (peerIdx < 0) return;
    auto &p = h.hap_peers[peerIdx];
    const bool ipChanged = p.addr.family != addr.family || p.addr.port != addr.port ||
                           p.addr.scope_id != addr.scope_id || std::memcmp(p.addr.bytes, addr.bytes, 16U) != 0;
    const bool cfgChanged = p.config_number != 0U && ad.config_number != p.config_number;
    const bool stateChanged = p.state_number != 0U && ad.state_number != p.state_number;
    if (ipChanged) {
        // Stage unauthenticated mDNS IP change; never tear down an active verified session before Pair Verify!
        p.pending_addr = addr;
        p.has_pending_addr = true;
        if (p.session == nullptr || !haus_hap_session_alive(p.session)) {
            p.addr = addr;
            p.has_pending_addr = false;
            for (auto &d : h.devices.slots) {
                if (d.in_use == 0U || d.proto != HAUS_PROTO_HAP_IP || findHapPeerIndex(h, d.device_id) != peerIdx)
                    continue;
                d.addr = addr;
            }
        }
    }
    if (cfgChanged) p.needs_db_refresh = true;
    p.config_number = ad.config_number;
    p.state_number = ad.state_number;
    if (cfgChanged) (void)persistHapPeerSlot(h, p);
    if ((ipChanged && p.session == nullptr) || cfgChanged || (stateChanged && p.session == nullptr)) {
        p.backoff_ms = 2000U;
        p.next_retry_ms = nowMs;
        if (h.exec != nullptr) {
            for (const auto &d : h.devices.slots) {
                if (d.in_use != 0U && d.proto == HAUS_PROTO_HAP_IP && findHapPeerIndex(h, d.device_id) == peerIdx) {
                    (void)enqueuePollOp(h, d.device_id, HAUS_PRIO_EVENT, HAUS_EXEC_OP_RECONCILE,
                                        HAUS_ACTOR_SYSTEM_RECOVERY, nowMs);
                    break;
                }
            }
        }
    }
}

inline bool unpairHapDeviceOnRemove(haus_hub_t &h, std::uint32_t devId, int hapPeerIdx) {
    if (hapPeerIdx < 0 || h.hap_peers == nullptr) return true;
    auto &slot = h.hap_peers[hapPeerIdx];
    for (const auto &od : h.devices.slots) {
        if (od.in_use != 0U && od.proto == HAUS_PROTO_HAP_IP && findHapPeerIndex(h, od.device_id) == hapPeerIdx) {
            if (slot.device_id == devId) slot.device_id = od.device_id; // Keep primary device_id valid for sibling!
            return true;
        }
    }
    if (slot.io_busy) return false; // Caller (deviceRemoveImpl) also refuses while io_busy is active.
    const haus_hap_peer_t peerSnap = slot.peer;
    const haus_net_addr_t addrSnap = slot.addr;
    haus_hap_identity_t idSnap = h.hap_id;
    const haus_net_policy_t polSnap = h.policy;
    haus_hap_session_t *liveSess = slot.session;
    slot.session = nullptr;
    slot.io_busy = true;
    const auto lockFn = h.io_lock_fn;
    auto *lockCtx = h.io_lock_ctx;
    if (h.io_unlock_fn) h.io_unlock_fn(lockCtx);
    bool unpaired = false;
    haus_hap_error_t uerr{};
    if (liveSess != nullptr && haus_hap_session_alive(liveSess)) {
        unpaired = haus_hap_pairing_remove(liveSess, idSnap.id, &uerr);
        haus_hap_session_close(liveSess);
    } else if (h.hap_id_ready) {
        auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
        auto *tmp = liveSess != nullptr
                        ? liveSess
                        : static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
        liveSess = tmp;
        if (work != nullptr && tmp != nullptr &&
            haus_hap_pair_verify(&polSnap, &addrSnap, &idSnap, &peerSnap, work, HAUS_HAP_WORK_BYTES, nullptr, nullptr,
                                 tmp, &uerr)) {
            unpaired = haus_hap_pairing_remove(tmp, idSnap.id, &uerr);
            haus_hap_session_close(tmp);
        }
        if (work != nullptr) {
            crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
            std::free(work);
        }
    }
    if (liveSess != nullptr) {
        crypto::zeroize(std::span<std::uint8_t>(liveSess->opaque, sizeof liveSess->opaque));
        std::free(liveSess);
    }
    crypto::zeroize(std::span<std::uint8_t>(idSnap.seed, sizeof idSnap.seed));
    if (lockFn) lockFn(lockCtx);
    if (h.store.mounted) {
        char pkey[32]{};
        hapPeerRecordKey(pkey, peerSnap.id);
        (void)haus_domain_delete(&h.store, HAUS_REC_HAP_PEER, pkey, nullptr);
        std::snprintf(pkey, sizeof pkey, "hp:%.22s", peerSnap.id);
        (void)haus_domain_delete(&h.store, HAUS_REC_ENDPOINT, pkey, nullptr);
        std::snprintf(pkey, sizeof pkey, "%lu", static_cast<unsigned long>(devId));
        (void)haus_domain_delete(&h.store, HAUS_REC_HAP_PEER, pkey, nullptr);
    }
    if (h.hap_peers != nullptr) {
        crypto::zeroize(std::span<std::uint8_t>(reinterpret_cast<std::uint8_t *>(&h.hap_peers[hapPeerIdx]),
                                                sizeof h.hap_peers[hapPeerIdx]));
        maybeFreeHapPeers(h);
    }
    return unpaired;
}

} // namespace haus::hub_detail

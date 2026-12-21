/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Unlocked HomeKit (HAP-IP) shared-session command/poll helpers and boot restore for haus_hub_t.
 * Keeps io.hpp and store.hpp well within the 500-line ceiling while reusing 1 TCP session per peer.
 */

#pragma once

#include "haus/crypto/secure.hpp"
#include "haus/net/hap/mapping.hpp"
#include "haus/runtime/alloc.hpp"
#include "haus/runtime/hub.hpp"
#include "haus/wire/le.hpp"
#include "haus/wire/text.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <span>

namespace haus::hub_detail {

inline bool isPermanentHapErr(const haus_hap_error_t &err) {
    if (err.fault == HAUS_HAP_INPUT || err.fault == HAUS_HAP_POLICY || err.fault == HAUS_HAP_CAMERA) return true;
    if (err.fault == HAUS_HAP_ACCESSORY) {
        return err.hap_status == -70401 || err.hap_status == -70404 || err.hap_status == -70405 ||
               err.hap_status == -70409 || err.hap_status == -70410;
    }
    return false;
}

inline void stageHapEventDuringIo(void *ctx, const haus_hap_item_t *item) {
    auto *res = static_cast<haus_hub_io_result_t *>(ctx);
    if (res == nullptr || item == nullptr || !item->has_value || res->hap_ev_count >= HAUS_HAP_STAGED_EV_MAX) return;
    auto &dst = res->hap_evs[res->hap_ev_count++];
    std::memset(&dst, 0, sizeof dst);
    dst.aid = item->aid;
    dst.iid = item->iid;
    dst.prop_slot = 0xFFU;
    dst.valid = true;
    dst.is_raw = true;
    dst.raw_kind = static_cast<std::uint8_t>(item->value.kind);
    dst.raw_flag = item->value.flag;
    dst.raw_int = item->value.integer;
    if (item->value.text != nullptr && item->value.text_len > 0U) {
        const std::size_t n =
            item->value.text_len < sizeof(dst.raw_text) - 1U ? item->value.text_len : sizeof(dst.raw_text) - 1U;
        std::memcpy(dst.raw_text, item->value.text, n);
        dst.raw_text[n] = '\0';
    }
}

inline void releaseHapEventCb(bool ownedSess, haus_hap_session_t *sess, haus_hub_io_result_t *outRes) {
    if (ownedSess) {
        haus_hap_session_close(sess);
        crypto::zeroize(std::span<std::uint8_t>(sess->opaque, sizeof sess->opaque));
        std::free(sess);
    } else {
        haus_hap_session_set_event_cb(sess, nullptr, nullptr);
        if (outRes != nullptr && !haus_hap_session_alive(sess)) outRes->hap_session_dropped = true;
    }
}

inline bool ensureHapSessionUnlocked(const haus_hub_io_target_t &t, haus_hub_io_result_t &res, haus_hap_error_t &err) {
    if (t.hap_session == nullptr) return false;
    haus_hap_session_set_event_cb(t.hap_session, stageHapEventDuringIo, &res);
    if (haus_hap_session_alive(t.hap_session)) return true;
    auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
    if (work == nullptr) return false;
    const bool ok = haus_hap_pair_verify(&t.policy, &t.addr, &t.hap_id, &t.hap_peer, work, HAUS_HAP_WORK_BYTES,
                                         stageHapEventDuringIo, &res, t.hap_session, &err);
    crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
    std::free(work);
    if (!ok) return false;
    res.hap_session_opened = true;
    const std::uint64_t aid = t.hap_aid == 0U ? 1U : t.hap_aid;
    if (t.has_hap_bindings && t.hap_bindings.count > 0U) {
        for (std::uint8_t i = 0U; i < t.hap_bindings.count && i < HAUS_HAP_MAX_BINDINGS; ++i) {
            if ((t.hap_bindings.items[i].perms & hap_map::kPermNotify) != 0U) {
                haus_hap_error_t serr{};
                (void)haus_hap_subscribe(t.hap_session, aid, t.hap_bindings.items[i].iid, true, &serr);
            }
        }
    } else {
        haus_hap_error_t serr{};
        (void)haus_hap_subscribe(t.hap_session, aid, t.hap_iid == 0U ? 10U : t.hap_iid, true, &serr);
    }
    return true;
}

inline haus_io_outcome_t execHapCommandUnlocked(const haus_hub_io_target_t &t, std::uint16_t cmdId, std::int32_t arg,
                                                bool on, haus_hub_io_result_t *res) {
    if (!t.has_hap) return HAUS_IO_FAIL_PERMANENT;
    haus_hap_error_t err{};
    if (res != nullptr) {
        res->has_hap_peer_idx = true;
        res->hap_peer_idx = t.hap_peer_idx;
    }
    haus_hap_session_t *sess = t.hap_session;
    bool ownedSess = false;
    if (sess == nullptr) {
        sess = static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
        if (sess == nullptr) return HAUS_IO_ALLOC_FAILED;
        ownedSess = true;
        auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
        if (work == nullptr) {
            std::free(sess);
            return HAUS_IO_ALLOC_FAILED;
        }
        const bool vOk = haus_hap_pair_verify(&t.policy, &t.addr, &t.hap_id, &t.hap_peer, work, HAUS_HAP_WORK_BYTES,
                                              nullptr, nullptr, sess, &err);
        crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
        std::free(work);
        if (!vOk) {
            crypto::zeroize(std::span<std::uint8_t>(sess->opaque, sizeof sess->opaque));
            std::free(sess);
            return isPermanentHapErr(err) ? HAUS_IO_FAIL_PERMANENT : HAUS_IO_FAIL_BEFORE_SEND;
        }
    } else if (res != nullptr) {
        if (!ensureHapSessionUnlocked(t, *res, err)) {
            res->hap_session_dropped = true;
            return isPermanentHapErr(err) ? HAUS_IO_FAIL_PERMANENT : HAUS_IO_FAIL_BEFORE_SEND;
        }
    } else {
        auto *tmpRes = static_cast<haus_hub_io_result_t *>(std::calloc(1U, sizeof(haus_hub_io_result_t)));
        const bool ok = tmpRes != nullptr && ensureHapSessionUnlocked(t, *tmpRes, err);
        std::free(tmpRes);
        if (!ok) return isPermanentHapErr(err) ? HAUS_IO_FAIL_PERMANENT : HAUS_IO_FAIL_BEFORE_SEND;
        haus_hap_session_set_event_cb(sess, nullptr, nullptr);
    }
    const std::uint64_t aid = t.hap_aid == 0U ? 1U : t.hap_aid;
    std::uint64_t targetIid = t.hap_iid == 0U ? 10U : t.hap_iid;
    haus_hap_value_t val{};
    char numBuf[16]{};
    if (t.has_hap_bindings && t.hap_bindings.count > 0U) {
        hap_map::DevBindings db{};
        db.aid = aid;
        db.count = t.hap_bindings.count <= 4U ? t.hap_bindings.count : 4U;
        for (std::uint8_t i = 0U; i < db.count; ++i) {
            db.items[i].iid = t.hap_bindings.items[i].iid;
            db.items[i].char_type = t.hap_bindings.items[i].char_type;
            db.items[i].format = t.hap_bindings.items[i].format;
            db.items[i].perms = t.hap_bindings.items[i].perms;
            db.items[i].prop_slot = t.hap_bindings.items[i].prop_slot;
        }
        const auto *b = hap_map::encodeCommandForHap(db, cmdId, arg, on, val, numBuf, sizeof numBuf);
        if (b == nullptr) {
            releaseHapEventCb(ownedSess, sess, nullptr);
            return HAUS_IO_FAIL_PERMANENT;
        }
        targetIid = b->iid;
    } else {
        if (cmdId != HAUS_CMD_SET_ON_OFF && cmdId != HAUS_CMD_TOGGLE) {
            releaseHapEventCb(ownedSess, sess, nullptr);
            return HAUS_IO_FAIL_PERMANENT;
        }
        val.kind = HAUS_HAP_VALUE_BOOL;
        val.flag = on;
    }
    const bool wOk = haus_hap_write(sess, aid, targetIid, &val, &err);
    releaseHapEventCb(ownedSess, sess, res);
    if (wOk) return HAUS_IO_ACK;
    return isPermanentHapErr(err) ? HAUS_IO_FAIL_PERMANENT : HAUS_IO_TIMEOUT_AMBIGUOUS;
}

inline bool pollHapTargetUnlocked(const haus_hub_io_target_t &t, haus_hub_io_result_t &res) {
    if (!t.has_hap) return false;
    haus_hap_error_t err{};
    haus_hap_session_t *sess = t.hap_session;
    bool ownedSess = false;
    if (sess == nullptr) {
        sess = static_cast<haus_hap_session_t *>(std::calloc(1U, sizeof(haus_hap_session_t)));
        if (sess == nullptr) return false;
        ownedSess = true;
        auto *work = static_cast<std::uint8_t *>(std::calloc(1U, HAUS_HAP_WORK_BYTES));
        if (work == nullptr) {
            std::free(sess);
            return false;
        }
        const bool vOk = haus_hap_pair_verify(&t.policy, &t.addr, &t.hap_id, &t.hap_peer, work, HAUS_HAP_WORK_BYTES,
                                              nullptr, nullptr, sess, &err);
        crypto::zeroize(std::span<std::uint8_t>(work, HAUS_HAP_WORK_BYTES));
        std::free(work);
        if (!vOk) {
            crypto::zeroize(std::span<std::uint8_t>(sess->opaque, sizeof sess->opaque));
            std::free(sess);
            return false;
        }
    } else if (!ensureHapSessionUnlocked(t, res, err)) {
        res.hap_session_dropped = true;
        return false;
    }
    if (t.hap_needs_db_refresh && haus_hap_session_alive(sess)) {
        haus_hap_census_t cen{};
        std::size_t cc = 0U;
        if (haus_hap_accessories(sess, nullptr, 0U, &cc, &cen, &err)) res.hap_db_refreshed = true;
    }
    const std::uint64_t aid = t.hap_aid == 0U ? 1U : t.hap_aid;
    std::uint64_t ids[4][2]{};
    std::size_t idCount = 0U;
    if (t.has_hap_bindings && t.hap_bindings.count > 0U) {
        for (std::uint8_t i = 0U; i < t.hap_bindings.count && i < HAUS_HAP_MAX_BINDINGS && idCount < 4U; ++i) {
            if ((t.hap_bindings.items[i].perms & hap_map::kPermRead) != 0U &&
                t.hap_bindings.items[i].prop_slot < HAUS_STATE_FIELDS_PER_EP) {
                ids[idCount][0] = aid;
                ids[idCount][1] = t.hap_bindings.items[i].iid;
                ++idCount;
            }
        }
    }
    if (idCount == 0U) {
        ids[0][0] = aid;
        ids[0][1] = t.hap_iid == 0U ? 10U : t.hap_iid;
        idCount = 1U;
    }
    struct RC {
        haus_hub_io_result_t *res;
        const haus_hub_io_target_t *t;
        bool got = false;
    } rctx{&res, &t, false};
    const bool ok =
        haus_hap_read(
            sess, ids, idCount,
            [](void *c, const haus_hap_item_t *item) {
                auto *rc = static_cast<RC *>(c);
                if (item == nullptr || item->status != 0 || !item->has_value) return;
                hap_map::Binding b{};
                b.char_type = hap_map::kCharOn;
                b.prop_slot = HAUS_PROP_ON_OFF;
                if (rc->t->has_hap_bindings) {
                    for (std::uint8_t k = 0U; k < rc->t->hap_bindings.count; ++k) {
                        if (rc->t->hap_bindings.items[k].iid == item->iid) {
                            b.char_type = rc->t->hap_bindings.items[k].char_type;
                            b.prop_slot = rc->t->hap_bindings.items[k].prop_slot;
                            break;
                        }
                    }
                }
                const auto val = hap_map::hapValueToHaus(b, item->value);
                if (!val || b.prop_slot >= HAUS_STATE_FIELDS_PER_EP) return;
                rc->got = true;
                if (rc->res->extra_count < 4U) {
                    rc->res->extra_props[rc->res->extra_count] = b.prop_slot;
                    rc->res->extra_vals[rc->res->extra_count] = *val;
                    ++rc->res->extra_count;
                }
                if (b.prop_slot == HAUS_PROP_ON_OFF) rc->res->on = (*val != 0);
                else if (b.prop_slot == HAUS_PROP_LEVEL) {
                    rc->res->has_level = true;
                    rc->res->level = *val;
                }
            },
            &rctx, &err) &&
        rctx.got;
    if (ownedSess) {
        haus_hap_session_close(sess);
        crypto::zeroize(std::span<std::uint8_t>(sess->opaque, sizeof sess->opaque));
        std::free(sess);
    } else {
        haus_hap_session_set_event_cb(sess, nullptr, nullptr);
        if (!haus_hap_session_alive(sess)) res.hap_session_dropped = true;
    }
    return ok;
}

inline constexpr std::size_t kHapBindRecBytes = 12U + HAUS_HAP_MAX_BINDINGS * 28U;

inline bool hapPeerMatchesDev(const haus_hub_hap_slot_t &slot, const haus_local_device_t &dev) {
    if (!slot.in_use) return false;
    if (slot.device_id == dev.device_id) return true;
    const std::size_t plen = std::strlen(slot.peer.id);
    return plen > 0U && std::strncmp(dev.stable_id, slot.peer.id, plen) == 0 &&
           (dev.stable_id[plen] == '\0' || dev.stable_id[plen] == ':');
}

inline int findHapPeerIndex(const haus_hub_t &h, std::uint32_t devId) {
    if (h.hap_peers == nullptr) return -1;
    const haus_local_device_t *dev = nullptr;
    for (const auto &d : h.devices.slots)
        if (d.in_use != 0U && d.device_id == devId) {
            dev = &d;
            break;
        }
    const auto *meta = findMetaConst(h, devId);
    if (meta != nullptr && meta->hap_bindings != nullptr && meta->hap_bindings->peer_idx < HAUS_HUB_MAX_HAP_PEERS) {
        const auto &cached = h.hap_peers[meta->hap_bindings->peer_idx];
        if (cached.in_use && (dev == nullptr || hapPeerMatchesDev(cached, *dev)))
            return static_cast<int>(meta->hap_bindings->peer_idx);
    }
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
        if (!h.hap_peers[i].in_use) continue;
        if (h.hap_peers[i].device_id == devId || (dev != nullptr && hapPeerMatchesDev(h.hap_peers[i], *dev)))
            return static_cast<int>(i);
    }
    return -1;
}

inline int findHapPeerById(const haus_hub_t &h, const char *peerId) {
    if (h.hap_peers == nullptr || peerId == nullptr || peerId[0] == '\0') return -1;
    for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i)
        if (h.hap_peers[i].in_use && std::strcmp(h.hap_peers[i].peer.id, peerId) == 0) return static_cast<int>(i);
    return -1;
}

inline bool loadHapBindingsFromStore(haus_hub_t &h, std::uint32_t devId, haus_hap_dev_bindings_t &out) {
    if (!h.store.mounted) return false;
    std::array<std::uint8_t, kHapBindRecBytes> rec{};
    std::size_t n = 0U;
    char key[24]{};
    makeIdKey(key, "hap:", devId);
    if (haus_domain_get(&h.store, HAUS_REC_ENDPOINT, key, rec.data(), rec.size(), &n, nullptr) != HAUS_STORE_OK ||
        n != rec.size() || rec[0] != 'H' || rec[1] != 'B' || rec[2] != 1U || rec[3] > HAUS_HAP_MAX_BINDINGS)
        return false;
    std::memset(&out, 0, sizeof out);
    const std::span<const std::uint8_t> in(rec);
    out.count = rec[3];
    out.category = rec[4];
    out.peer_idx = rec[5];
    out.flags = rec[6];
    out.cap_mask = wire::get32(in, 8U);
    for (std::size_t i = 0U; i < HAUS_HAP_MAX_BINDINGS; ++i) {
        const std::size_t off = 12U + i * 28U;
        out.items[i].iid = wire::get64(in, off);
        out.items[i].service_iid = wire::get64(in, off + 8U);
        out.items[i].char_type = wire::get32(in, off + 16U);
        out.items[i].service_type = wire::get32(in, off + 20U);
        out.items[i].format = rec[off + 24U];
        out.items[i].perms = rec[off + 25U];
        out.items[i].prop_slot = rec[off + 26U];
        out.items[i].cap_kind = rec[off + 27U];
    }
    return true;
}

inline bool restoreHapState(haus_hub_t &h) {
    std::array<std::uint8_t, HAUS_HAP_RECORD_MAX> hapBuf{};
    std::size_t hapLen = 0U;
    const auto identity =
        haus_domain_get(&h.store, HAUS_REC_HAP_IDENTITY, "ctrl", hapBuf.data(), hapBuf.size(), &hapLen, nullptr);
    if (identity == HAUS_STORE_OK && haus_hap_identity_decode(hapBuf.data(), hapLen, &h.hap_id)) {
        h.hap_id_ready = true;
    } else if (identity == HAUS_STORE_ERR_NOT_FOUND && haus_hap_identity_create(h.auth.identity.hub_id, &h.hap_id)) {
        const std::size_t enc = haus_hap_identity_encode(&h.hap_id, hapBuf.data(), hapBuf.size());
        h.hap_id_ready =
            enc && haus_domain_put(&h.store, HAUS_REC_HAP_IDENTITY, "ctrl", hapBuf.data(), enc, true, nullptr) ==
                       HAUS_STORE_OK;
    }
    crypto::zeroize(hapBuf);
    struct HapRestore {
        haus_hub_t &hub;
        bool complete = true;
    } restore{h, true};
    if (haus_domain_scan(
            &h.store, HAUS_REC_HAP_PEER,
            [](void *ctx, haus_record_kind_t, const char *key, uint64_t, bool tomb, const uint8_t *val,
               size_t len) -> bool {
                if (tomb) return true;
                auto &boot = *static_cast<HapRestore *>(ctx);
                auto &hub = boot.hub;
                haus_hap_peer_t peer{};
                if (!haus_hap_peer_decode(val, len, &peer)) return true;
                std::uint32_t devId = 0U;
                if (key != nullptr && key[0] == 'p' && key[1] == ':') {
                    for (const auto &d : hub.devices.slots) {
                        if (d.in_use != 0U && d.proto == HAUS_PROTO_HAP_IP) {
                            const std::size_t plen = std::strlen(peer.id);
                            if (std::strncmp(d.stable_id, peer.id, plen) == 0 &&
                                (d.stable_id[plen] == '\0' || d.stable_id[plen] == ':')) {
                                devId = d.device_id;
                                break;
                            }
                        }
                    }
                    if (devId == 0U) return true;
                } else {
                    const auto parsedId = wire::integer(key);
                    if (!parsedId.has_value() || *parsedId <= 0 || *parsedId > UINT32_MAX) return true;
                    devId = static_cast<std::uint32_t>(*parsedId);
                    const auto *device = findDevice(hub, devId);
                    if (!device || device->proto != HAUS_PROTO_HAP_IP || std::strcmp(device->stable_id, peer.id) != 0)
                        return true;
                }
                auto *peers = ensureHapPeers(hub);
                if (peers == nullptr) {
                    boot.complete = false;
                    return false;
                }
                if (findHapPeerById(hub, peer.id) >= 0) return true;
                for (std::size_t i = 0U; i < HAUS_HUB_MAX_HAP_PEERS; ++i) {
                    auto &slot = peers[i];
                    if (slot.in_use) continue;
                    slot.in_use = true;
                    slot.device_id = devId;
                    slot.peer = peer;
                    slot.backoff_ms = 2000U;
                    if (const auto *d = findDevice(hub, devId)) slot.addr = d->addr;
                    std::array<std::uint8_t, 36> pmeta{};
                    std::size_t mlen = 0U;
                    char mkey[32]{};
                    std::snprintf(mkey, sizeof mkey, "hp:%.22s", peer.id);
                    if (haus_domain_get(&hub.store, HAUS_REC_ENDPOINT, mkey, pmeta.data(), pmeta.size(), &mlen,
                                        nullptr) == HAUS_STORE_OK &&
                        mlen == pmeta.size() && pmeta[0] == 'H' && pmeta[1] == 'P' && pmeta[2] == 1U) {
                        const std::span<const std::uint8_t> in(pmeta);
                        slot.addr.family = pmeta[3];
                        slot.addr.port = wire::get16(in, 4U);
                        std::memcpy(slot.addr.bytes, pmeta.data() + 6U, 16U);
                        slot.addr.scope_id = wire::get32(in, 22U);
                        slot.config_number = wire::get32(in, 26U);
                        slot.state_number = wire::get32(in, 30U);
                    }
                    break;
                }
                return true;
            },
            &restore) != HAUS_STORE_OK ||
        !restore.complete)
        return false;
    for (const auto &d : h.devices.slots) {
        if (d.in_use == 0U || d.proto != HAUS_PROTO_HAP_IP) continue;
        haus_hap_dev_bindings_t b{};
        if (loadHapBindingsFromStore(h, d.device_id, b)) {
            const int pidx = findHapPeerIndex(h, d.device_id);
            if (pidx >= 0) b.peer_idx = static_cast<std::uint8_t>(pidx);
            if (auto *m = findMeta(h, d.device_id)) {
                m->hap_bindings =
                    static_cast<haus_hap_dev_bindings_t *>(std::calloc(1U, sizeof(haus_hap_dev_bindings_t)));
                if (m->hap_bindings != nullptr) *m->hap_bindings = b;
            }
        }
    }
    return true;
}

} // namespace haus::hub_detail

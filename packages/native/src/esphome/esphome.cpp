/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESPHome Native API client (haus/net/esphome.h): Plaintext & Noise_NNpsk0_25519_ChaChaPoly_SHA256
 * transport, stack-safe bounded Protobuf I/O, entity enumeration (with camera detection),
 * multi-entity commands, keepalive ping, graceful disconnect, and FoxyIR IR transceiver support.
 */

#include "haus/net/esphome.h"
#include "haus/net/esphome.hpp"

#include "haus/crypto/secure.hpp"
#include "haus/net/http.h"
#include "haus/platform/net.h"

#include <array>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <span>
#include <string_view>

namespace {

using namespace haus::esphome;

constexpr std::uint64_t kMaxNoiseNonce = 0xFFFFFFFFFFFFFFF0ULL;

bool recvExact(haus_socket_t fd, std::uint8_t *dst, std::size_t len) {
    std::size_t got = 0U;
    while (got < len) {
        const int n = haus_net_recv_some(fd, nullptr, dst + got, len - got);
        if (n <= 0) return false;
        got += static_cast<std::size_t>(n);
    }
    return true;
}

bool sendNoiseFrame(haus_socket_t fd, std::span<const std::uint8_t> payload) {
    if (payload.size() > 0xffffU) return false;
    const std::uint8_t hdr[3] = {0x01U, static_cast<std::uint8_t>(payload.size() >> 8U),
                                 static_cast<std::uint8_t>(payload.size() & 0xffU)};
    return haus_net_send_all(fd, nullptr, hdr, sizeof hdr) &&
           (payload.empty() || haus_net_send_all(fd, nullptr, payload.data(), payload.size()));
}

bool recvNoiseFrame(haus_socket_t fd, std::uint8_t *buf, std::size_t cap, std::size_t &outLen) {
    std::uint8_t hdr[3]{};
    if (!recvExact(fd, hdr, sizeof hdr) || hdr[0] != 0x01U) return false;
    const std::size_t len = (static_cast<std::size_t>(hdr[1]) << 8U) | hdr[2];
    if (len > cap) return false;
    if (len > 0U && !recvExact(fd, buf, len)) return false;
    outLen = len;
    return true;
}

bool noiseHandshake(haus_esphome_client_t &c, const std::uint8_t psk[32]) {
    static constexpr std::uint8_t kPrologue[14] = {'N', 'o', 'i', 's', 'e', 'A', 'P', 'I', 'I', 'n', 'i', 't', 0, 0};
    NoiseState st{};
    st.init(kPrologue);
    st.mixKeyAndHash(std::span<const std::uint8_t>(psk, 32U));

    if (!sendNoiseFrame(c.fd, {})) return false;
    std::array<std::uint8_t, 128> srvHello{};
    std::size_t srvLen = 0U;
    if (!recvNoiseFrame(c.fd, srvHello.data(), srvHello.size(), srvLen) || srvLen == 0U || srvHello[0] != 0x01U)
        return false;
    // Parse optional ServerHello "name\0mac\0" so MAC/name are captured immediately.
    if (srvLen > 2U) {
        const std::size_t nEnd = static_cast<std::size_t>(
            std::memchr(srvHello.data() + 1U, 0, srvLen - 1U)
                ? static_cast<const std::uint8_t *>(std::memchr(srvHello.data() + 1U, 0, srvLen - 1U)) - srvHello.data()
                : srvLen);
        if (nEnd > 1U) copyPbStr(c.info.name, sizeof c.info.name, std::span<const std::uint8_t>(srvHello.data() + 1U, nEnd - 1U));
        if (nEnd + 1U < srvLen) {
            const std::size_t rem = srvLen - (nEnd + 1U);
            const auto *mNul = static_cast<const std::uint8_t *>(std::memchr(srvHello.data() + nEnd + 1U, 0, rem));
            const std::size_t mLen = mNul ? static_cast<std::size_t>(mNul - (srvHello.data() + nEnd + 1U)) : rem;
            if (mLen > 0U) copyPbStr(c.info.mac, sizeof c.info.mac, std::span<const std::uint8_t>(srvHello.data() + nEnd + 1U, mLen));
        }
    }

    std::array<std::uint8_t, 32> eSk{}, ePub{};
    if (!haus_hap_x25519_keygen(eSk.data(), ePub.data())) return false;
    st.mixHash(ePub);
    st.mixKey(ePub);
    std::array<std::uint8_t, 49> msg1{};
    msg1[0] = 0x00U;
    std::memcpy(msg1.data() + 1U, ePub.data(), 32U);
    if (!st.encryptAndHash({}, msg1.data() + 33U) || !sendNoiseFrame(c.fd, msg1)) {
        haus::crypto::zeroize(eSk);
        return false;
    }

    std::array<std::uint8_t, 96> msg2{};
    std::size_t m2Len = 0U;
    if (!recvNoiseFrame(c.fd, msg2.data(), msg2.size(), m2Len) || m2Len < 49U || msg2[0] != 0x00U) {
        if (m2Len > 0U && msg2[0] == 0x01U) c.auth_failed = true;
        haus::crypto::zeroize(eSk);
        return false;
    }
    const auto rePub = std::span<const std::uint8_t>(msg2.data() + 1U, 32U);
    st.mixHash(rePub);
    st.mixKey(rePub);
    std::array<std::uint8_t, 32> ee{};
    const bool dhOk = haus_hap_x25519_shared(eSk.data(), rePub.data(), ee.data());
    haus::crypto::zeroize(eSk);
    if (!dhOk) { haus::crypto::zeroize(ee); return false; }
    st.mixKey(ee);
    haus::crypto::zeroize(ee);
    std::uint8_t dummy[16]{};
    if (!st.decryptAndHash(std::span<const std::uint8_t>(msg2.data() + 33U, m2Len - 33U), dummy)) {
        c.auth_failed = true;
        return false;
    }
    st.split(c.tx_key, c.rx_key);
    c.tx_nonce = 0U; c.rx_nonce = 0U; c.encrypted = true;
    return true;
}

inline void freeBuf(std::uint8_t *p, std::size_t n, bool z) { if (p) { if (z) haus::crypto::zeroize({p, n}); std::free(p); } }
bool sendMsg(haus_esphome_client_t &c, std::uint32_t msgType, std::span<const std::uint8_t> payload) {
    if (!c.connected || payload.size() > HAUS_ESPHOME_MAX_PAYLOAD) return false;
    if (!c.encrypted) {
        std::array<std::uint8_t, 16> hdr{};
        PbWriter w{hdr};
        w.byte(0x00U); w.varint(payload.size()); w.varint(msgType);
        return haus_net_send_all(c.fd, nullptr, hdr.data(), w.pos) &&
               (payload.empty() || haus_net_send_all(c.fd, nullptr, payload.data(), payload.size()));
    }
    if (c.tx_nonce >= kMaxNoiseNonce) return false;
    const std::size_t ptLen = 4U + payload.size();
    std::array<std::uint8_t, 280> smallBuf{};
    std::uint8_t *buf = smallBuf.data();
    std::uint8_t *heapBuf = nullptr;
    if (ptLen + 16U > smallBuf.size()) {
        heapBuf = static_cast<std::uint8_t *>(std::malloc(ptLen + 16U));
        if (!heapBuf) return false;
        buf = heapBuf;
    }
    buf[0] = static_cast<std::uint8_t>((msgType >> 8U) & 0xffU);
    buf[1] = static_cast<std::uint8_t>(msgType & 0xffU);
    buf[2] = static_cast<std::uint8_t>((payload.size() >> 8U) & 0xffU);
    buf[3] = static_cast<std::uint8_t>(payload.size() & 0xffU);
    if (!payload.empty()) std::memcpy(buf + 4U, payload.data(), payload.size());
    std::uint8_t nonce[12]{};
    NoiseState::makeNonce(c.tx_nonce++, nonce);
    const bool encOk = haus_hap_aead_encrypt(c.tx_key, nonce, nullptr, 0U, buf, ptLen, buf, buf + ptLen);
    const bool ok = encOk && sendNoiseFrame(c.fd, std::span<const std::uint8_t>(buf, ptLen + 16U));
    if (heapBuf) freeBuf(heapBuf, ptLen + 16U, true);
    else haus::crypto::zeroize(smallBuf);
    return ok;
}

bool recvMsg(haus_esphome_client_t &c, std::uint32_t &outType, std::uint8_t *outBuf, std::size_t cap, std::size_t &outLen) {
    if (!c.connected) return false;
    if (!c.encrypted) {
        std::uint8_t preamble = 0U;
        if (!recvExact(c.fd, &preamble, 1U) || preamble != 0x00U) return false;
        auto readNetVarint = [&](std::uint32_t &v) -> bool {
            std::uint64_t acc = 0U;
            for (std::uint32_t shift = 0U; shift < 35U; shift += 7U) {
                std::uint8_t b = 0U;
                if (!recvExact(c.fd, &b, 1U)) return false;
                acc |= static_cast<std::uint64_t>(b & 0x7fU) << shift;
                if ((b & 0x80U) == 0U) { if (acc > UINT32_MAX) return false; v = static_cast<std::uint32_t>(acc); return true; }
            }
            return false;
        };
        std::uint32_t len = 0U, type = 0U;
        if (!readNetVarint(len) || !readNetVarint(type) || len > cap || len > HAUS_ESPHOME_MAX_PAYLOAD) return false;
        if (len > 0U && !recvExact(c.fd, outBuf, len)) return false;
        outType = type; outLen = len;
        return true;
    }
    if (c.rx_nonce >= kMaxNoiseNonce) return false;
    const std::size_t fcap = (cap < HAUS_ESPHOME_MAX_PAYLOAD ? cap : HAUS_ESPHOME_MAX_PAYLOAD) + 20U;
    std::uint8_t *frame = static_cast<std::uint8_t *>(std::malloc(fcap));
    if (!frame) return false;
    std::size_t flen = 0U;
    const bool got = recvNoiseFrame(c.fd, frame, fcap, flen) && flen >= 20U;
    bool ok = false;
    if (got) {
        const std::size_t ptLen = flen - 16U;
        std::uint8_t nonce[12]{};
        NoiseState::makeNonce(c.rx_nonce++, nonce);
        if (haus_hap_aead_decrypt(c.rx_key, nonce, nullptr, 0U, frame, ptLen, frame + ptLen, frame)) {
            outType = (static_cast<std::uint32_t>(frame[0]) << 8U) | frame[1];
            const std::size_t plen = (static_cast<std::uint32_t>(frame[2]) << 8U) | frame[3];
            if (4U + plen <= ptLen && plen <= cap) {
                if (plen > 0U) std::memcpy(outBuf, frame + 4U, plen);
                outLen = plen;
                ok = true;
            }
        }
    }
    freeBuf(frame, fcap, true);
    return ok;
}

bool skipPbWire(std::span<const std::uint8_t> pb, std::size_t &pos, std::uint32_t w) {
    if (w == 0U) { std::uint64_t v = 0U; return readVarint(pb, pos, v); }
    if (w == 2U) { std::uint64_t len = 0U; if (!readVarint(pb, pos, len) || len > pb.size() - pos) return false; pos += static_cast<std::size_t>(len); return true; }
    if (w == 5U && pos + 4U <= pb.size()) { pos += 4U; return true; }
    if (w == 1U && pos + 8U <= pb.size()) { pos += 8U; return true; }
    return false;
}

void parseHelloResp(std::span<const std::uint8_t> pb, haus_esphome_info_t &info) {
    std::size_t pos = 0U;
    while (pos < pb.size()) {
        std::uint64_t tag = 0U;
        if (!readVarint(pb, pos, tag)) break;
        const auto f = static_cast<std::uint32_t>(tag >> 3U), w = static_cast<std::uint32_t>(tag & 7U);
        if (w == 0U && (f == 1U || f == 2U)) {
            std::uint64_t v = 0U; if (!readVarint(pb, pos, v)) break;
            (f == 1U ? info.api_major : info.api_minor) = static_cast<std::uint16_t>(v);
        } else if (w == 2U && f == 4U && info.name[0] == '\0') {
            std::uint64_t len = 0U; if (!readVarint(pb, pos, len) || len > pb.size() - pos) break;
            copyPbStr(info.name, sizeof info.name, pb.subspan(pos, static_cast<std::size_t>(len)));
            pos += static_cast<std::size_t>(len);
        } else if (!skipPbWire(pb, pos, w)) break;
    }
}

bool connectRespInvalidPassword(std::span<const std::uint8_t> pb) {
    std::size_t pos = 0U;
    while (pos < pb.size()) {
        std::uint64_t tag = 0U;
        if (!readVarint(pb, pos, tag)) break;
        const auto f = static_cast<std::uint32_t>(tag >> 3U), w = static_cast<std::uint32_t>(tag & 7U);
        if (w == 0U && f == 1U) { std::uint64_t v = 0U; return readVarint(pb, pos, v) && v != 0U; }
        if (!skipPbWire(pb, pos, w)) break;
    }
    return false;
}

void parseDeviceInfo(std::span<const std::uint8_t> pb, haus_esphome_info_t &info) {
    std::size_t pos = 0U;
    while (pos < pb.size()) {
        std::uint64_t tag = 0U;
        if (!readVarint(pb, pos, tag)) break;
        const auto f = static_cast<std::uint32_t>(tag >> 3U), w = static_cast<std::uint32_t>(tag & 7U);
        if (w == 2U) {
            std::uint64_t len = 0U; if (!readVarint(pb, pos, len) || len > pb.size() - pos) break;
            const auto sl = pb.subspan(pos, static_cast<std::size_t>(len)); pos += static_cast<std::size_t>(len);
            if (f == 2U) copyPbStr(info.name, sizeof info.name, sl);
            else if (f == 3U) copyPbStr(info.mac, sizeof info.mac, sl);
            else if (f == 10U) copyPbStr(info.project_name, sizeof info.project_name, sl);
            else if (f == 11U) copyPbStr(info.project_version, sizeof info.project_version, sl);
        } else if (!skipPbWire(pb, pos, w)) break;
    }
    info.is_foxyir = std::strcmp(info.project_name, "haus.foxyir") == 0;
}

int pollImpl(haus_esphome_client_t *c, uint32_t timeout_ms, bool nonblock, haus_esphome_event_t *out) {
    if (!c || !out) return nonblock ? -1 : 0;
    if (c->has_held) { *out = c->held; c->has_held = false; return 1; }
    if (!c->connected) return nonblock ? -1 : 0;
    const int rdy = haus_platform_wait_readable(c->fd, nonblock ? 0U : timeout_ms);
    if (rdy == 0) return 0;
    if (rdy < 0) { haus_esphome_close(c); return -1; }
    std::uint8_t *rbuf = static_cast<std::uint8_t *>(std::malloc(HAUS_ESPHOME_MAX_PAYLOAD));
    if (!rbuf) return 0;
    std::uint32_t rtype = 0U;
    std::size_t rlen = 0U;
    const bool got = recvMsg(*c, rtype, rbuf, HAUS_ESPHOME_MAX_PAYLOAD, rlen);
    if (!got) { freeBuf(rbuf, HAUS_ESPHOME_MAX_PAYLOAD, c->encrypted); haus_esphome_close(c); return -1; }
    if (rtype == HAUS_ESPHOME_MSG_PING_REQ) { freeBuf(rbuf, HAUS_ESPHOME_MAX_PAYLOAD, c->encrypted); (void)sendMsg(*c, HAUS_ESPHOME_MSG_PING_RESP, {}); return 0; }
    if (rtype == HAUS_ESPHOME_MSG_DISCONNECT_REQ) {
        freeBuf(rbuf, HAUS_ESPHOME_MAX_PAYLOAD, c->encrypted); (void)sendMsg(*c, HAUS_ESPHOME_MSG_DISCONNECT_RESP, {}); haus_esphome_close(c); return -1;
    }
    const bool decoded = decodeStateEvent(rtype, std::span<const std::uint8_t>(rbuf, rlen), *out);
    freeBuf(rbuf, HAUS_ESPHOME_MAX_PAYLOAD, c->encrypted);
    return decoded ? 1 : 0;
}

} // namespace

extern "C" {

void haus_esphome_init(haus_esphome_client_t *c) {
    if (!c) return;
    std::memset(c, 0, sizeof *c);
    c->fd = HAUS_INVALID_SOCKET;
}

bool haus_esphome_connect_ex(haus_esphome_client_t *c, const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                             const char *client_name, const uint8_t psk32[32], const char *password,
                             uint32_t timeout_ms) {
    if (!c || !policy || !addr) return false;
    haus_esphome_close(c);
    c->auth_failed = false;
    c->fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HTTP, timeout_ms == 0U ? 2000U : timeout_ms);
    if (!haus_socket_valid(c->fd)) return false;
    c->connected = true;
    if (psk32 && !noiseHandshake(*c, psk32)) { haus_esphome_close(c); return false; }

    std::uint8_t *rbuf = static_cast<std::uint8_t *>(std::malloc(HAUS_ESPHOME_MAX_PAYLOAD));
    if (!rbuf) { haus_esphome_close(c); return false; }
    std::array<std::uint8_t, 96> pb{};
    PbWriter hw{pb};
    hw.fieldStr(1U, client_name ? client_name : "haus");
    hw.fieldVarint(2U, 1U);
    hw.fieldVarint(3U, 10U);
    std::uint32_t rtype = 0U;
    std::size_t rlen = 0U;
    bool ok = sendMsg(*c, HAUS_ESPHOME_MSG_HELLO_REQ, std::span<const std::uint8_t>(pb.data(), hw.pos)) &&
              recvMsg(*c, rtype, rbuf, HAUS_ESPHOME_MAX_PAYLOAD, rlen) && rtype == HAUS_ESPHOME_MSG_HELLO_RESP;
    if (ok) parseHelloResp(std::span<const std::uint8_t>(rbuf, rlen), c->info);
    if (ok) {
        std::array<std::uint8_t, 96> cp{};
        PbWriter cw{cp};
        if (password && password[0]) cw.fieldStr(1U, password);
        ok = !cw.overflow && sendMsg(*c, HAUS_ESPHOME_MSG_CONNECT_REQ, std::span<const std::uint8_t>(cp.data(), cw.pos)) &&
             recvMsg(*c, rtype, rbuf, HAUS_ESPHOME_MAX_PAYLOAD, rlen) && rtype == HAUS_ESPHOME_MSG_CONNECT_RESP;
        haus::crypto::zeroize(cp);
        if (ok && connectRespInvalidPassword(std::span<const std::uint8_t>(rbuf, rlen))) {
            c->auth_failed = true; ok = false;
        }
    }
    if (ok && sendMsg(*c, HAUS_ESPHOME_MSG_DEVICE_INFO_REQ, {}) &&
        recvMsg(*c, rtype, rbuf, HAUS_ESPHOME_MAX_PAYLOAD, rlen) && rtype == HAUS_ESPHOME_MSG_DEVICE_INFO_RESP)
        parseDeviceInfo(std::span<const std::uint8_t>(rbuf, rlen), c->info);
    freeBuf(rbuf, HAUS_ESPHOME_MAX_PAYLOAD, c->encrypted);
    if (!ok) { haus_esphome_close(c); return false; }
    return true;
}

bool haus_esphome_connect(haus_esphome_client_t *c, const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                          const char *client_name, const uint8_t psk32[32], uint32_t timeout_ms) {
    return haus_esphome_connect_ex(c, policy, addr, client_name, psk32, nullptr, timeout_ms);
}

bool haus_esphome_list_entities(haus_esphome_client_t *c, haus_esphome_entity_t *out_list, size_t max_entities,
                                size_t *out_count, bool *out_camera_detected) {
    if (!c || !c->connected) return false;
    if (out_count) *out_count = 0U;
    if (out_camera_detected) *out_camera_detected = false;
    if (!sendMsg(*c, HAUS_ESPHOME_MSG_LIST_ENTITIES_REQ, {})) return false;
    std::uint8_t *rbuf = static_cast<std::uint8_t *>(std::malloc(HAUS_ESPHOME_MAX_PAYLOAD));
    if (!rbuf) return false;
    size_t count = 0U;
    bool done = false;
    for (unsigned guard = 0U; guard < 128U; ++guard) {
        std::uint32_t rtype = 0U;
        std::size_t rlen = 0U;
        if (!recvMsg(*c, rtype, rbuf, HAUS_ESPHOME_MAX_PAYLOAD, rlen)) { haus_esphome_close(c); break; }
        if (rtype == HAUS_ESPHOME_MSG_PING_REQ) { (void)sendMsg(*c, HAUS_ESPHOME_MSG_PING_RESP, {}); continue; }
        if (rtype == HAUS_ESPHOME_MSG_LIST_DONE) { done = true; break; }
        haus_esphome_entity_t ent{};
        if (decodeListEntity(rtype, std::span<const std::uint8_t>(rbuf, rlen), ent)) {
            if (ent.kind == HAUS_ESPHOME_ENT_CAMERA) { if (out_camera_detected) *out_camera_detected = true; continue; }
            if (out_list && count < max_entities) out_list[count++] = ent;
        }
    }
    freeBuf(rbuf, HAUS_ESPHOME_MAX_PAYLOAD, c->encrypted);
    if (out_count) *out_count = count;
    return done;
}

bool haus_esphome_subscribe_states(haus_esphome_client_t *c) {
    return c && sendMsg(*c, HAUS_ESPHOME_MSG_SUBSCRIBE_STATES_REQ, {});
}

bool haus_esphome_ping(haus_esphome_client_t *c) {
    if (!c || !c->connected || !sendMsg(*c, HAUS_ESPHOME_MSG_PING_REQ, {})) return false;
    std::uint8_t *rbuf = static_cast<std::uint8_t *>(std::malloc(HAUS_ESPHOME_MAX_PAYLOAD));
    if (!rbuf) return false;
    bool ok = false;
    for (unsigned i = 0U; i < 16U; ++i) {
        std::uint32_t rtype = 0U; std::size_t rlen = 0U;
        if (!recvMsg(*c, rtype, rbuf, HAUS_ESPHOME_MAX_PAYLOAD, rlen)) { haus_esphome_close(c); break; }
        if (rtype == HAUS_ESPHOME_MSG_PING_RESP) { ok = true; break; }
        if (rtype == HAUS_ESPHOME_MSG_PING_REQ) { (void)sendMsg(*c, HAUS_ESPHOME_MSG_PING_RESP, {}); continue; }
        haus_esphome_event_t ev{};
        if (!c->has_held && decodeStateEvent(rtype, std::span<const std::uint8_t>(rbuf, rlen), ev)) {
            c->held = ev; c->has_held = true;
        }
    }
    freeBuf(rbuf, HAUS_ESPHOME_MAX_PAYLOAD, c->encrypted);
    return ok;
}

bool haus_esphome_switch_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on) {
    if (!c) return false;
    std::array<std::uint8_t, 24> pb{}; PbWriter w{pb};
    w.fieldFixed32(1U, entity_key); w.fieldVarint(2U, on ? 1U : 0U);
    return sendMsg(*c, HAUS_ESPHOME_MSG_SWITCH_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_light_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on, uint8_t brightness) {
    if (!c) return false;
    std::array<std::uint8_t, 32> pb{}; PbWriter w{pb};
    w.fieldFixed32(1U, entity_key); w.fieldVarint(2U, 1U); w.fieldVarint(3U, on ? 1U : 0U);
    w.fieldVarint(4U, 1U); w.fieldFloat(5U, static_cast<float>(brightness) / 255.0F);
    return sendMsg(*c, HAUS_ESPHOME_MSG_LIGHT_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_light_ct_cmd(haus_esphome_client_t *c, uint32_t entity_key, uint16_t kelvin) {
    if (!c || kelvin < 1500U || kelvin > 9000U) return false;
    std::array<std::uint8_t, 32> pb{}; PbWriter w{pb};
    w.fieldFixed32(1U, entity_key); w.fieldVarint(2U, 1U); w.fieldVarint(3U, 1U);
    w.fieldVarint(12U, 1U); w.fieldFloat(13U, 1000000.0F / static_cast<float>(kelvin));
    return sendMsg(*c, HAUS_ESPHOME_MSG_LIGHT_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_cover_cmd(haus_esphome_client_t *c, uint32_t entity_key, int32_t position_pct) {
    if (!c) return false;
    std::array<std::uint8_t, 32> pb{}; PbWriter w{pb};
    w.fieldFixed32(1U, entity_key);
    if (position_pct < 0) w.fieldVarint(8U, 1U); // stop = true
    else {
        const float p = static_cast<float>(position_pct > 100 ? 100 : position_pct) / 100.0F;
        w.fieldVarint(4U, 1U); w.fieldFloat(5U, p);
    }
    return sendMsg(*c, HAUS_ESPHOME_MSG_COVER_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_fan_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on, uint8_t speed_pct) {
    if (!c) return false;
    std::array<std::uint8_t, 32> pb{}; PbWriter w{pb};
    w.fieldFixed32(1U, entity_key); w.fieldVarint(2U, 1U); w.fieldVarint(3U, on ? 1U : 0U);
    w.fieldVarint(10U, 1U); w.fieldVarint(11U, speed_pct > 100U ? 100U : speed_pct);
    return sendMsg(*c, HAUS_ESPHOME_MSG_FAN_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_climate_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool has_mode, int32_t mode,
                              bool has_target, int32_t target_centi_c) {
    if (!c) return false;
    std::array<std::uint8_t, 40> pb{}; PbWriter w{pb};
    w.fieldFixed32(1U, entity_key);
    if (has_mode) { w.fieldVarint(2U, 1U); w.fieldVarint(3U, static_cast<std::uint64_t>(mode >= 0 ? mode : 0)); }
    if (has_target) { w.fieldVarint(4U, 1U); w.fieldFloat(5U, static_cast<float>(target_centi_c) / 100.0F); }
    return sendMsg(*c, HAUS_ESPHOME_MSG_CLIMATE_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_lock_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool locked) {
    if (!c) return false;
    std::array<std::uint8_t, 24> pb{}; PbWriter w{pb};
    w.fieldFixed32(1U, entity_key); w.fieldVarint(2U, locked ? 1U : 0U);
    return sendMsg(*c, HAUS_ESPHOME_MSG_LOCK_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_button_cmd(haus_esphome_client_t *c, uint32_t entity_key) {
    if (!c) return false;
    std::array<std::uint8_t, 16> pb{}; PbWriter w{pb};
    w.fieldFixed32(1U, entity_key);
    return sendMsg(*c, HAUS_ESPHOME_MSG_BUTTON_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_valid_ir_code(const char *ir_code) {
    if (!ir_code || !ir_code[0]) return false;
    const std::string_view s(ir_code);
    if (s.size() < 9U || s.size() > 64U) return false;
    const std::size_t c1 = s.find(':'), c2 = c1 != std::string_view::npos ? s.find(':', c1 + 1U) : std::string_view::npos;
    if (c1 == std::string_view::npos || c2 == std::string_view::npos || s.find(':', c2 + 1U) != std::string_view::npos)
        return false;
    const std::string_view proto = s.substr(0U, c1), a = s.substr(c1 + 1U, c2 - c1 - 1U), b = s.substr(c2 + 1U);
    static constexpr std::string_view kProtos[] = {"nec", "samsung", "sony", "lg", "panasonic", "rc5", "rc6", "jvc"};
    bool pOk = false;
    for (const auto p : kProtos) if (proto == p) { pOk = true; break; }
    auto isHex = [](std::string_view x) {
        if (x.size() < 3U || x.size() > 18U || x[0] != '0' || (x[1] != 'x' && x[1] != 'X')) return false;
        for (std::size_t i = 2U; i < x.size(); ++i) {
            const char ch = x[i];
            if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F'))) return false;
        }
        return true;
    };
    return pOk && isHex(a) && isHex(b);
}

bool haus_esphome_foxyir_tx(haus_esphome_client_t *c, uint32_t entity_key, const char *ir_code) {
    if (!c || !haus_esphome_valid_ir_code(ir_code)) return false;
    std::array<std::uint8_t, 128> pb{}; PbWriter w{pb};
    w.fieldFixed32(1U, entity_key); w.fieldStr(2U, ir_code);
    return !w.overflow && sendMsg(*c, HAUS_ESPHOME_MSG_TEXT_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_poll_event(haus_esphome_client_t *c, uint32_t timeout_ms, haus_esphome_event_t *out) {
    return pollImpl(c, timeout_ms, false, out) == 1;
}

int haus_esphome_poll_nonblock(haus_esphome_client_t *c, haus_esphome_event_t *out) {
    return pollImpl(c, 0U, true, out);
}

void haus_esphome_close(haus_esphome_client_t *c) {
    if (!c) return;
    if (c->connected && haus_socket_valid(c->fd)) (void)sendMsg(*c, HAUS_ESPHOME_MSG_DISCONNECT_REQ, {});
    if (haus_socket_valid(c->fd)) { haus_platform_close(c->fd); c->fd = HAUS_INVALID_SOCKET; }
    c->connected = false; c->encrypted = false; c->has_held = false;
    haus::crypto::zeroize(std::span<std::uint8_t>(c->tx_key, sizeof c->tx_key));
    haus::crypto::zeroize(std::span<std::uint8_t>(c->rx_key, sizeof c->rx_key));
}

} // extern "C"

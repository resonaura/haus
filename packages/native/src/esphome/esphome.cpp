/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESPHome Native API client (haus/net/esphome.h): Plaintext & Noise_NNpsk0_25519_ChaChaPoly_SHA256
 * transport, Protobuf control messages, and FoxyIR IR transceiver support.
 */

#include "haus/net/esphome.h"
#include "haus/net/esphome.hpp"

#include "haus/crypto/secure.hpp"
#include "haus/net/http.h"
#include "haus/platform/net.h"

#include <array>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>

namespace {

using namespace haus::esphome;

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
    std::uint8_t hdr[3] = {0x01U, static_cast<std::uint8_t>(payload.size() >> 8U),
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
    // ESPHome Noise prologue: "NoiseAPIInit\0\0" (14 bytes).
    static constexpr std::uint8_t kPrologue[14] = {'N', 'o', 'i', 's', 'e', 'A', 'P', 'I', 'I', 'n', 'i', 't', 0, 0};
    NoiseState st{};
    st.init(kPrologue);
    st.mixKeyAndHash(std::span<const std::uint8_t>(psk, 32U));

    // Step 0: Client hello (empty Noise frame), receive Server hello (0x01 + name + NUL + mac + NUL).
    if (!sendNoiseFrame(c.fd, {})) return false;
    std::array<std::uint8_t, 128> srvHello{};
    std::size_t srvLen = 0U;
    if (!recvNoiseFrame(c.fd, srvHello.data(), srvHello.size(), srvLen) || srvLen == 0U || srvHello[0] != 0x01U)
        return false;

    // Step 1 (-> psk, e): generate ephemeral X25519 keypair, send 0x00 || e_pub || encrypt("").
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

    // Step 2 (<- e, ee): receive 0x00 || re_pub(32) || tag(16).
    std::array<std::uint8_t, 64> msg2{};
    std::size_t m2Len = 0U;
    if (!recvNoiseFrame(c.fd, msg2.data(), msg2.size(), m2Len) || m2Len < 49U || msg2[0] != 0x00U) {
        haus::crypto::zeroize(eSk);
        return false;
    }
    const auto rePub = std::span<const std::uint8_t>(msg2.data() + 1U, 32U);
    st.mixHash(rePub);
    st.mixKey(rePub);
    std::array<std::uint8_t, 32> ee{};
    const bool dhOk = haus_hap_x25519_shared(eSk.data(), rePub.data(), ee.data());
    haus::crypto::zeroize(eSk);
    if (!dhOk) return false;
    st.mixKey(ee);
    haus::crypto::zeroize(ee);
    std::uint8_t dummy[16]{};
    if (!st.decryptAndHash(std::span<const std::uint8_t>(msg2.data() + 33U, m2Len - 33U), dummy)) return false;

    st.split(c.tx_key, c.rx_key);
    c.tx_nonce = 0U;
    c.rx_nonce = 0U;
    c.encrypted = true;
    return true;
}

bool sendMsg(haus_esphome_client_t &c, std::uint32_t msgType, std::span<const std::uint8_t> payload) {
    if (!c.connected || payload.size() > HAUS_ESPHOME_MAX_PAYLOAD) return false;
    if (!c.encrypted) {
        std::array<std::uint8_t, 16> hdr{};
        PbWriter w{hdr};
        w.byte(0x00U);
        w.varint(payload.size());
        w.varint(msgType);
        return haus_net_send_all(c.fd, nullptr, hdr.data(), w.pos) &&
               (payload.empty() || haus_net_send_all(c.fd, nullptr, payload.data(), payload.size()));
    }
    std::array<std::uint8_t, HAUS_ESPHOME_MAX_PAYLOAD + 4U> pt{};
    pt[0] = static_cast<std::uint8_t>((msgType >> 8U) & 0xffU);
    pt[1] = static_cast<std::uint8_t>(msgType & 0xffU);
    pt[2] = static_cast<std::uint8_t>((payload.size() >> 8U) & 0xffU);
    pt[3] = static_cast<std::uint8_t>(payload.size() & 0xffU);
    if (!payload.empty()) std::memcpy(pt.data() + 4U, payload.data(), payload.size());
    const std::size_t ptLen = 4U + payload.size();
    std::array<std::uint8_t, HAUS_ESPHOME_MAX_PAYLOAD + 20U> ct{};
    std::uint8_t nonce[12]{};
    NoiseState::makeNonce(c.tx_nonce++, nonce);
    if (!haus_hap_aead_encrypt(c.tx_key, nonce, nullptr, 0U, pt.data(), ptLen, ct.data(), ct.data() + ptLen))
        return false;
    return sendNoiseFrame(c.fd, std::span<const std::uint8_t>(ct.data(), ptLen + 16U));
}

bool recvMsg(haus_esphome_client_t &c, std::uint32_t &outType, std::uint8_t *outBuf, std::size_t cap,
             std::size_t &outLen) {
    if (!c.connected) return false;
    if (!c.encrypted) {
        std::uint8_t preamble = 0U;
        if (!recvExact(c.fd, &preamble, 1U) || preamble != 0x00U) return false;
        auto readNetVarint = [&](std::uint64_t &v) -> bool {
            v = 0U;
            std::uint32_t shift = 0U;
            while (shift < 35U) {
                std::uint8_t b = 0U;
                if (!recvExact(c.fd, &b, 1U)) return false;
                v |= static_cast<std::uint64_t>(b & 0x7fU) << shift;
                if ((b & 0x80U) == 0U) return true;
                shift += 7U;
            }
            return false;
        };
        std::uint64_t len = 0U, type = 0U;
        if (!readNetVarint(len) || !readNetVarint(type) || len > cap) return false;
        if (len > 0U && !recvExact(c.fd, outBuf, static_cast<std::size_t>(len))) return false;
        outType = static_cast<std::uint32_t>(type);
        outLen = static_cast<std::size_t>(len);
        return true;
    }
    std::array<std::uint8_t, HAUS_ESPHOME_MAX_PAYLOAD + 24U> frame{};
    std::size_t flen = 0U;
    if (!recvNoiseFrame(c.fd, frame.data(), frame.size(), flen) || flen < 20U) return false;
    const std::size_t ptLen = flen - 16U;
    std::array<std::uint8_t, HAUS_ESPHOME_MAX_PAYLOAD + 8U> pt{};
    std::uint8_t nonce[12]{};
    NoiseState::makeNonce(c.rx_nonce++, nonce);
    if (!haus_hap_aead_decrypt(c.rx_key, nonce, nullptr, 0U, frame.data(), ptLen, frame.data() + ptLen, pt.data()))
        return false;
    outType = (static_cast<std::uint32_t>(pt[0]) << 8U) | pt[1];
    const std::size_t plen = (static_cast<std::size_t>(pt[2]) << 8U) | pt[3];
    if (4U + plen > ptLen || plen > cap) return false;
    if (plen > 0U) std::memcpy(outBuf, pt.data() + 4U, plen);
    outLen = plen;
    return true;
}

void copyPbStr(char *dst, std::size_t cap, std::span<const std::uint8_t> src) {
    std::memset(dst, 0, cap);
    if (cap < 2U) return;
    const std::size_t n = src.size() < cap - 1U ? src.size() : cap - 1U;
    if (n > 0U) std::memcpy(dst, src.data(), n);
}

void parseDeviceInfo(std::span<const std::uint8_t> pb, haus_esphome_info_t &info) {
    std::size_t pos = 0U;
    while (pos < pb.size()) {
        std::uint64_t tag = 0U;
        if (!readVarint(pb, pos, tag)) break;
        const std::uint32_t field = static_cast<std::uint32_t>(tag >> 3U);
        const std::uint32_t wire = static_cast<std::uint32_t>(tag & 7U);
        if (wire == 0U) {
            std::uint64_t v = 0U;
            if (!readVarint(pb, pos, v)) break;
        } else if (wire == 2U) {
            std::uint64_t len = 0U;
            if (!readVarint(pb, pos, len) || pos + len > pb.size()) break;
            const auto slice = pb.subspan(pos, static_cast<std::size_t>(len));
            pos += static_cast<std::size_t>(len);
            if (field == 2U) copyPbStr(info.name, sizeof info.name, slice);
            else if (field == 3U) copyPbStr(info.mac, sizeof info.mac, slice);
            else if (field == 10U) copyPbStr(info.project_name, sizeof info.project_name, slice);
            else if (field == 11U) copyPbStr(info.project_version, sizeof info.project_version, slice);
        } else if (wire == 5U && pos + 4U <= pb.size()) {
            pos += 4U;
        } else if (wire == 1U && pos + 8U <= pb.size()) {
            pos += 8U;
        } else {
            break;
        }
    }
    info.is_foxyir = std::strcmp(info.project_name, "haus.foxyir") == 0;
}

} // namespace

extern "C" {

void haus_esphome_init(haus_esphome_client_t *c) {
    if (c == nullptr) return;
    std::memset(c, 0, sizeof *c);
    c->fd = HAUS_INVALID_SOCKET;
}

bool haus_esphome_connect(haus_esphome_client_t *c, const haus_net_policy_t *policy, const haus_net_addr_t *addr,
                          const char *client_name, const uint8_t psk32[32], uint32_t timeout_ms) {
    if (c == nullptr || policy == nullptr || addr == nullptr) return false;
    haus_esphome_close(c);
    c->fd = haus_net_tcp_connect(policy, addr, HAUS_NET_CAP_HTTP, timeout_ms == 0U ? 2000U : timeout_ms);
    if (!haus_socket_valid(c->fd)) return false;
    c->connected = true;
    if (psk32 != nullptr && !noiseHandshake(*c, psk32)) {
        haus_esphome_close(c);
        return false;
    }

    // 1. HelloRequest (field 1: client_info, field 2: api_version_major=1, field 3: minor=10).
    std::array<std::uint8_t, 96> pb{};
    PbWriter hw{pb};
    hw.fieldStr(1U, client_name != nullptr ? client_name : "haus");
    hw.fieldVarint(2U, 1U);
    hw.fieldVarint(3U, 10U);
    std::uint32_t rtype = 0U;
    std::array<std::uint8_t, HAUS_ESPHOME_MAX_PAYLOAD> rbuf{};
    std::size_t rlen = 0U;
    if (!sendMsg(*c, HAUS_ESPHOME_MSG_HELLO_REQ, std::span<const std::uint8_t>(pb.data(), hw.pos)) ||
        !recvMsg(*c, rtype, rbuf.data(), rbuf.size(), rlen) || rtype != HAUS_ESPHOME_MSG_HELLO_RESP) {
        haus_esphome_close(c);
        return false;
    }

    // 2. ConnectRequest -> ConnectResponse.
    if (!sendMsg(*c, HAUS_ESPHOME_MSG_CONNECT_REQ, {}) ||
        !recvMsg(*c, rtype, rbuf.data(), rbuf.size(), rlen) || rtype != HAUS_ESPHOME_MSG_CONNECT_RESP) {
        haus_esphome_close(c);
        return false;
    }

    // 3. DeviceInfoRequest -> DeviceInfoResponse (discovers project_name e.g. "haus.foxyir").
    if (sendMsg(*c, HAUS_ESPHOME_MSG_DEVICE_INFO_REQ, {}) &&
        recvMsg(*c, rtype, rbuf.data(), rbuf.size(), rlen) && rtype == HAUS_ESPHOME_MSG_DEVICE_INFO_RESP) {
        parseDeviceInfo(std::span<const std::uint8_t>(rbuf.data(), rlen), c->info);
    }
    return true;
}

bool haus_esphome_subscribe_states(haus_esphome_client_t *c) {
    return c != nullptr && sendMsg(*c, HAUS_ESPHOME_MSG_SUBSCRIBE_STATES_REQ, {});
}

bool haus_esphome_switch_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on) {
    if (c == nullptr) return false;
    std::array<std::uint8_t, 24> pb{};
    PbWriter w{pb};
    w.fieldFixed32(1U, entity_key);
    w.fieldVarint(2U, on ? 1U : 0U);
    return sendMsg(*c, HAUS_ESPHOME_MSG_SWITCH_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_light_cmd(haus_esphome_client_t *c, uint32_t entity_key, bool on, uint8_t brightness) {
    if (c == nullptr) return false;
    std::array<std::uint8_t, 32> pb{};
    PbWriter w{pb};
    w.fieldFixed32(1U, entity_key);
    w.fieldVarint(2U, 1U); // has_state
    w.fieldVarint(3U, on ? 1U : 0U);
    w.fieldVarint(4U, 1U); // has_brightness
    const float bri = static_cast<float>(brightness) / 255.0F;
    std::uint32_t bits = 0U;
    std::memcpy(&bits, &bri, sizeof bits);
    w.fieldFixed32(5U, bits);
    return sendMsg(*c, HAUS_ESPHOME_MSG_LIGHT_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_foxyir_tx(haus_esphome_client_t *c, uint32_t entity_key, const char *ir_code) {
    if (c == nullptr || ir_code == nullptr || ir_code[0] == '\0') return false;
    std::array<std::uint8_t, 128> pb{};
    PbWriter w{pb};
    w.fieldFixed32(1U, entity_key);
    w.fieldStr(2U, ir_code);
    return !w.overflow && sendMsg(*c, HAUS_ESPHOME_MSG_TEXT_CMD, std::span<const std::uint8_t>(pb.data(), w.pos));
}

bool haus_esphome_poll_event(haus_esphome_client_t *c, uint32_t timeout_ms, haus_esphome_event_t *out) {
    if (c == nullptr || !c->connected || out == nullptr) return false;
    if (haus_platform_wait_readable(c->fd, timeout_ms) <= 0) return false;
    std::uint32_t rtype = 0U;
    std::array<std::uint8_t, HAUS_ESPHOME_MAX_PAYLOAD> rbuf{};
    std::size_t rlen = 0U;
    if (!recvMsg(*c, rtype, rbuf.data(), rbuf.size(), rlen)) {
        haus_esphome_close(c);
        return false;
    }
    if (rtype == HAUS_ESPHOME_MSG_PING_REQ) {
        (void)sendMsg(*c, HAUS_ESPHOME_MSG_PING_RESP, {});
        return false;
    }
    std::memset(out, 0, sizeof *out);
    out->msg_type = rtype;
    const auto pb = std::span<const std::uint8_t>(rbuf.data(), rlen);
    std::size_t pos = 0U;
    while (pos < pb.size()) {
        std::uint64_t tag = 0U;
        if (!readVarint(pb, pos, tag)) break;
        const std::uint32_t field = static_cast<std::uint32_t>(tag >> 3U);
        const std::uint32_t wire = static_cast<std::uint32_t>(tag & 7U);
        if (wire == 5U && pos + 4U <= pb.size()) {
            const std::uint32_t v = haus::wire::get32(pb, pos);
            pos += 4U;
            if (field == 1U) out->entity_key = v;
        } else if (wire == 0U) {
            std::uint64_t v = 0U;
            if (!readVarint(pb, pos, v)) break;
            if (field == 2U) out->state_bool = v != 0U;
        } else if (wire == 2U) {
            std::uint64_t len = 0U;
            if (!readVarint(pb, pos, len) || pos + len > pb.size()) break;
            if (field == 2U) copyPbStr(out->text, sizeof out->text, pb.subspan(pos, static_cast<std::size_t>(len)));
            pos += static_cast<std::size_t>(len);
        } else {
            break;
        }
    }
    return rtype == HAUS_ESPHOME_MSG_SWITCH_STATE || rtype == HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE;
}

void haus_esphome_close(haus_esphome_client_t *c) {
    if (c == nullptr) return;
    if (haus_socket_valid(c->fd)) {
        haus_platform_close(c->fd);
        c->fd = HAUS_INVALID_SOCKET;
    }
    c->connected = false;
    c->encrypted = false;
    haus::crypto::zeroize(std::span<std::uint8_t>(c->tx_key, sizeof c->tx_key));
    haus::crypto::zeroize(std::span<std::uint8_t>(c->rx_key, sizeof c->rx_key));
}

} // extern "C"

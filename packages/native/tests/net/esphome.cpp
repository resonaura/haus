/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * ESPHome Native API + FoxyIR host test (ASan+UBSan):
 * Verifies real loopback TCP exchanges for BOTH plaintext (0x00) AND encrypted
 * Noise_NNpsk0_25519_ChaChaPoly_SHA256 (0x01) sessions, DeviceInfo FoxyIR detection
 * ("haus.foxyir"), Switch command, FoxyIR IR transmit, and incoming FoxyIR IR receive events.
 */

#include "haus/net/esphome.h"
#include "haus/net/esphome.hpp"

#include <arpa/inet.h>
#include <array>
#include <atomic>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace {

using namespace haus::esphome;

bool sendAll(int fd, const std::uint8_t *buf, std::size_t len) {
    std::size_t off = 0U;
    while (off < len) {
        ssize_t n = send(fd, buf + off, len - off, 0);
        if (n <= 0) return false;
        off += static_cast<std::size_t>(n);
    }
    return true;
}

bool recvAll(int fd, std::uint8_t *buf, std::size_t len) {
    std::size_t off = 0U;
    while (off < len) {
        ssize_t n = recv(fd, buf + off, len - off, 0);
        if (n <= 0) return false;
        off += static_cast<std::size_t>(n);
    }
    return true;
}

struct MockEspHome {
    int lfd = -1;
    std::uint16_t port = 0U;
    bool useNoise = false;
    std::array<std::uint8_t, 32> psk{};
    std::atomic<bool> stop{false};
    std::atomic<int> switchCmds{0};
    std::atomic<int> txCmds{0};
    std::thread th;

    void start(bool noise, const std::uint8_t *key) {
        useNoise = noise;
        if (key != nullptr) std::memcpy(psk.data(), key, 32U);
        lfd = socket(AF_INET, SOCK_STREAM, 0);
        assert(lfd >= 0);
        int one = 1;
        setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
        sockaddr_in sin{};
        sin.sin_family = AF_INET;
        sin.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        assert(bind(lfd, reinterpret_cast<sockaddr *>(&sin), sizeof sin) == 0);
        socklen_t slen = sizeof sin;
        assert(getsockname(lfd, reinterpret_cast<sockaddr *>(&sin), &slen) == 0);
        port = ntohs(sin.sin_port);
        assert(listen(lfd, 4) == 0);
        th = std::thread([this] { serve(); });
    }

    void shutdown() {
        stop.store(true);
        if (lfd >= 0) {
            ::close(lfd);
            lfd = -1;
        }
        if (th.joinable()) th.join();
    }

    void serve() {
        while (!stop.load()) {
            pollfd p{lfd, POLLIN, 0};
            if (poll(&p, 1, 20) <= 0) continue;
            int fd = accept(lfd, nullptr, nullptr);
            if (fd < 0) continue;
            handleClient(fd);
            ::close(fd);
        }
    }

    void handleClient(int fd) {
        std::array<std::uint8_t, 32> rxKey{}, txKey{};
        std::uint64_t rxN = 0U, txN = 0U;

        auto sendNoise = [&](std::span<const std::uint8_t> pl) -> bool {
            std::uint8_t hdr[3] = {0x01U, static_cast<std::uint8_t>(pl.size() >> 8U),
                                   static_cast<std::uint8_t>(pl.size() & 0xffU)};
            return sendAll(fd, hdr, 3U) && (pl.empty() || sendAll(fd, pl.data(), pl.size()));
        };
        auto recvNoise = [&](std::vector<std::uint8_t> &out) -> bool {
            std::uint8_t hdr[3]{};
            if (!recvAll(fd, hdr, 3U) || hdr[0] != 0x01U) return false;
            std::size_t len = (static_cast<std::size_t>(hdr[1]) << 8U) | hdr[2];
            out.resize(len);
            return len == 0U || recvAll(fd, out.data(), len);
        };

        if (useNoise) {
            static constexpr std::uint8_t kPrologue[14] = {'N', 'o', 'i', 's', 'e', 'A', 'P',
                                                           'I', 'I', 'n', 'i', 't', 0,   0};
            NoiseState st{};
            st.init(kPrologue);
            st.mixKeyAndHash(psk);
            std::vector<std::uint8_t> frame;
            if (!recvNoise(frame)) return; // client hello
            const std::uint8_t srvHello[] = {0x01U, 'f', 'o', 'x', 'y', 'i', 'r', 0x00U, 'A', 'A', 0x00U};
            if (!sendNoise(srvHello)) return;
            if (!recvNoise(frame) || frame.size() < 49U || frame[0] != 0x00U) return;
            auto re = std::span<const std::uint8_t>(frame.data() + 1U, 32U);
            st.mixHash(re);
            st.mixKey(re);
            std::uint8_t dummy[16]{};
            if (!st.decryptAndHash(std::span<const std::uint8_t>(frame.data() + 33U, frame.size() - 33U), dummy))
                return;
            std::array<std::uint8_t, 32> eSk{}, ePub{}, ee{};
            if (!haus_hap_x25519_keygen(eSk.data(), ePub.data())) return;
            st.mixHash(ePub);
            st.mixKey(ePub);
            if (!haus_hap_x25519_shared(eSk.data(), re.data(), ee.data())) return;
            st.mixKey(ee);
            std::array<std::uint8_t, 49> msg2{};
            msg2[0] = 0x00U;
            std::memcpy(msg2.data() + 1U, ePub.data(), 32U);
            if (!st.encryptAndHash({}, msg2.data() + 33U) || !sendNoise(msg2)) return;
            // Initiator's txKey == Responder's rxKey; Initiator's rxKey == Responder's txKey.
            st.split(rxKey.data(), txKey.data());
        }

        auto sendMsg = [&](std::uint32_t type, std::span<const std::uint8_t> pl) -> bool {
            if (!useNoise) {
                std::array<std::uint8_t, 16> hdr{};
                PbWriter w{hdr};
                w.byte(0x00U);
                w.varint(pl.size());
                w.varint(type);
                return sendAll(fd, hdr.data(), w.pos) && (pl.empty() || sendAll(fd, pl.data(), pl.size()));
            }
            std::vector<std::uint8_t> pt(4U + pl.size());
            pt[0] = static_cast<std::uint8_t>(type >> 8U);
            pt[1] = static_cast<std::uint8_t>(type & 0xffU);
            pt[2] = static_cast<std::uint8_t>(pl.size() >> 8U);
            pt[3] = static_cast<std::uint8_t>(pl.size() & 0xffU);
            if (!pl.empty()) std::memcpy(pt.data() + 4U, pl.data(), pl.size());
            std::vector<std::uint8_t> ct(pt.size() + 16U);
            std::uint8_t nonce[12]{};
            NoiseState::makeNonce(txN++, nonce);
            if (!haus_hap_aead_encrypt(txKey.data(), nonce, nullptr, 0U, pt.data(), pt.size(), ct.data(),
                                       ct.data() + pt.size()))
                return false;
            return sendNoise(ct);
        };

        auto recvMsg = [&](std::uint32_t &type, std::vector<std::uint8_t> &pl) -> bool {
            if (!useNoise) {
                std::uint8_t pre = 0U;
                if (!recvAll(fd, &pre, 1U) || pre != 0x00U) return false;
                auto rv = [&](std::uint64_t &v) {
                    v = 0U;
                    for (std::uint32_t s = 0U; s < 35U; s += 7U) {
                        std::uint8_t b = 0U;
                        if (!recvAll(fd, &b, 1U)) return false;
                        v |= static_cast<std::uint64_t>(b & 0x7fU) << s;
                        if ((b & 0x80U) == 0U) return true;
                    }
                    return false;
                };
                std::uint64_t len = 0U, t = 0U;
                if (!rv(len) || !rv(t)) return false;
                type = static_cast<std::uint32_t>(t);
                pl.resize(static_cast<std::size_t>(len));
                return len == 0U || recvAll(fd, pl.data(), pl.size());
            }
            std::vector<std::uint8_t> ct;
            if (!recvNoise(ct) || ct.size() < 20U) return false;
            std::vector<std::uint8_t> pt(ct.size() - 16U);
            std::uint8_t nonce[12]{};
            NoiseState::makeNonce(rxN++, nonce);
            if (!haus_hap_aead_decrypt(rxKey.data(), nonce, nullptr, 0U, ct.data(), pt.size(), ct.data() + pt.size(),
                                       pt.data()))
                return false;
            type = (static_cast<std::uint32_t>(pt[0]) << 8U) | pt[1];
            std::size_t len = (static_cast<std::size_t>(pt[2]) << 8U) | pt[3];
            if (4U + len > pt.size()) return false;
            pl.assign(pt.begin() + 4, pt.begin() + 4 + static_cast<std::ptrdiff_t>(len));
            return true;
        };

        std::uint32_t type = 0U;
        std::vector<std::uint8_t> pl;
        while (recvMsg(type, pl)) {
            if (type == HAUS_ESPHOME_MSG_HELLO_REQ) {
                (void)sendMsg(HAUS_ESPHOME_MSG_HELLO_RESP, {});
            } else if (type == HAUS_ESPHOME_MSG_CONNECT_REQ) {
                (void)sendMsg(HAUS_ESPHOME_MSG_CONNECT_RESP, {});
            } else if (type == HAUS_ESPHOME_MSG_DEVICE_INFO_REQ) {
                std::array<std::uint8_t, 128> pb{};
                PbWriter w{pb};
                w.fieldStr(2U, "foxyir-living");
                w.fieldStr(3U, "AA:BB:CC:DD:EE:FF");
                w.fieldStr(10U, "haus.foxyir");
                w.fieldStr(11U, "1.0.0");
                (void)sendMsg(HAUS_ESPHOME_MSG_DEVICE_INFO_RESP, std::span<const std::uint8_t>(pb.data(), w.pos));
            } else if (type == HAUS_ESPHOME_MSG_SUBSCRIBE_STATES_REQ) {
                std::array<std::uint8_t, 128> pb{};
                PbWriter w{pb};
                w.fieldFixed32(1U, 42U);
                w.fieldStr(2U, "{\"seq\":7,\"code\":\"nec:0x4:0x8\"}");
                (void)sendMsg(HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE, std::span<const std::uint8_t>(pb.data(), w.pos));
            } else if (type == HAUS_ESPHOME_MSG_SWITCH_CMD) {
                ++switchCmds;
            } else if (type == HAUS_ESPHOME_MSG_TEXT_CMD) {
                ++txCmds;
            }
        }
    }
};

void runCase(bool encrypted) {
    const std::uint8_t psk[32] = {0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb,
                                  0xcc, 0xdd, 0xee, 0xff, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd,
                                  0xef, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90};
    MockEspHome srv;
    srv.start(encrypted, encrypted ? psk : nullptr);

    haus_net_policy_t pol{};
    haus_net_policy_default(&pol);
    pol.allow_loopback = true;
    const haus_net_addr_t addr = haus_addr_ipv4(127, 0, 0, 1, srv.port);

    if (encrypted) {
        // Wrong PSK must be refused!
        std::uint8_t wrong[32]{};
        haus_esphome_client_t bad{};
        haus_esphome_init(&bad);
        assert(!haus_esphome_connect(&bad, &pol, &addr, "haus", wrong, 1000U));
    }

    haus_esphome_client_t cli{};
    haus_esphome_init(&cli);
    assert(haus_esphome_connect(&cli, &pol, &addr, "haus-nano", encrypted ? psk : nullptr, 1500U));
    assert(cli.encrypted == encrypted);
    assert(cli.info.is_foxyir);
    assert(std::strcmp(cli.info.name, "foxyir-living") == 0);
    assert(haus_esphome_subscribe_states(&cli));

    haus_esphome_event_t ev{};
    assert(haus_esphome_poll_event(&cli, 1000U, &ev));
    assert(ev.msg_type == HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE);
    assert(ev.entity_key == 42U);
    assert(std::strstr(ev.text, "nec:0x4:0x8") != nullptr);

    assert(haus_esphome_switch_cmd(&cli, 7U, true));
    assert(haus_esphome_foxyir_tx(&cli, 99U, "samsung:0x20:0xE0E040BF"));
    haus_esphome_close(&cli);
    srv.shutdown();
    assert(srv.switchCmds.load() == 1);
    assert(srv.txCmds.load() == 1);
}

} // namespace

int main() {
    runCase(false);
    runCase(true);
    std::printf("esphome + foxyir native API: PASS (plaintext + Noise_NNpsk0 encrypted)\n");
    return 0;
}

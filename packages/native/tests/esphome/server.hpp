/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Real loopback ESPHome Native API + FoxyIR server (Noise_NNpsk0 & plaintext) for lifecycle tests.
 */

#pragma once

#include "../net/accept.hpp"
#include "../net/eventually.hpp"

#include "haus/net/esphome.h"
#include "haus/net/esphome.hpp"

#include <arpa/inet.h>
#include <array>
#include <atomic>
#include <cassert>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace haus::esphome_test {

using namespace haus::esphome;

inline bool sendAll(int fd, const std::uint8_t *buf, std::size_t len) {
    std::size_t off = 0U;
    while (off < len) {
        const ssize_t n = send(fd, buf + off, len - off, 0);
        if (n <= 0) return false;
        off += static_cast<std::size_t>(n);
    }
    return true;
}

inline bool recvAll(int fd, std::uint8_t *buf, std::size_t len) {
    std::size_t off = 0U;
    while (off < len) {
        const ssize_t n = recv(fd, buf + off, len - off, 0);
        if (n <= 0) return false;
        off += static_cast<std::size_t>(n);
    }
    return true;
}

struct PeerConfig {
    bool useNoise = true;
    std::array<std::uint8_t, 32> psk{};
    std::string password;
    std::string name = "living-node";
    std::string mac = "AA:BB:CC:DD:EE:01";
    std::string projectName = "haus.foxyir";
    bool includeCamera = false;
    bool includeAllEntities = true;
};

struct LoopbackEsphomePeer {
    int lfd = -1;
    std::uint16_t port = 0U;
    PeerConfig cfg{};
    std::atomic<bool> stop{false};
    std::atomic<bool> dropActive{false};
    std::atomic<int> connections{0};
    std::atomic<int> closed{0};
    std::atomic<int> switchCmds{0};
    std::atomic<int> lightCmds{0};
    std::atomic<int> coverCmds{0};
    std::atomic<int> fanCmds{0};
    std::atomic<int> climateCmds{0};
    std::atomic<int> lockCmds{0};
    std::atomic<int> buttonCmds{0};
    std::atomic<int> irTxCmds{0};
    std::atomic<int> pings{0};
    std::mutex mu;
    std::string lastIrTx;
    struct QueuedFrame {
        std::uint32_t type;
        std::vector<std::uint8_t> payload;
    };
    std::vector<QueuedFrame> pendingPush;
    std::thread th;

    void start(const PeerConfig &c) {
        cfg = c;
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
        assert(listen(lfd, 8) == 0);
        stop.store(false);
        th = std::thread([this] { serve(); });
    }

    void pushFrame(std::uint32_t type, std::span<const std::uint8_t> pl) {
        std::lock_guard<std::mutex> lk(mu);
        pendingPush.push_back({type, std::vector<std::uint8_t>(pl.begin(), pl.end())});
    }

    void pushSwitchState(std::uint32_t key, bool on) {
        std::array<std::uint8_t, 24> pb{}; PbWriter w{pb};
        w.fieldFixed32(1U, key); w.fieldVarint(2U, on ? 1U : 0U);
        pushFrame(HAUS_ESPHOME_MSG_SWITCH_STATE, std::span<const std::uint8_t>(pb.data(), w.pos));
    }

    void pushLightState(std::uint32_t key, bool on, float bri, float mireds) {
        std::array<std::uint8_t, 48> pb{}; PbWriter w{pb};
        w.fieldFixed32(1U, key); w.fieldVarint(2U, on ? 1U : 0U);
        w.fieldFloat(3U, bri); w.fieldFloat(7U, mireds);
        pushFrame(HAUS_ESPHOME_MSG_LIGHT_STATE, std::span<const std::uint8_t>(pb.data(), w.pos));
    }

    void pushSensorState(std::uint32_t key, float val, bool missing = false) {
        std::array<std::uint8_t, 32> pb{}; PbWriter w{pb};
        w.fieldFixed32(1U, key); w.fieldFloat(2U, val);
        if (missing) w.fieldVarint(3U, 1U);
        pushFrame(HAUS_ESPHOME_MSG_SENSOR_STATE, std::span<const std::uint8_t>(pb.data(), w.pos));
    }

    void pushIrReceived(std::uint32_t key, std::uint32_t seq, const char *code) {
        char buf[96]{};
        std::snprintf(buf, sizeof buf, "{\"seq\":%u,\"code\":\"%s\"}", seq, code);
        std::array<std::uint8_t, 128> pb{}; PbWriter w{pb};
        w.fieldFixed32(1U, key); w.fieldStr(2U, buf);
        pushFrame(HAUS_ESPHOME_MSG_TEXT_SENSOR_STATE, std::span<const std::uint8_t>(pb.data(), w.pos));
    }

    void shutdown() {
        stop.store(true);
        if (th.joinable()) th.join();
        if (lfd >= 0) { ::close(lfd); lfd = -1; }
    }

    void serve() {
        while (!stop.load()) {
            pollfd p{lfd, POLLIN, 0};
            if (poll(&p, 1, 15) <= 0) continue;
            const int fd = acceptAtOnce(lfd);
            if (fd < 0) continue;
#ifdef SO_NOSIGPIPE
            const int nosig = 1;
            setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &nosig, sizeof nosig);
#endif
            ++connections;
            handleClient(fd);
            ::close(fd);
            ++closed;
        }
    }

    /** Ends the session of the client that is connected, and waits until its socket is closed. */
    [[nodiscard]] bool drop() {
        const int before = closed.load();
        dropActive.store(true);
        return eventually([&] { return closed.load() > before; });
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
            const std::size_t len = (static_cast<std::size_t>(hdr[1]) << 8U) | hdr[2];
            out.resize(len);
            return len == 0U || recvAll(fd, out.data(), len);
        };

        if (cfg.useNoise) {
            static constexpr std::uint8_t kPrologue[14] = {'N', 'o', 'i', 's', 'e', 'A', 'P',
                                                           'I', 'I', 'n', 'i', 't', 0,   0};
            NoiseState st{};
            st.init(kPrologue);
            st.mixKeyAndHash(cfg.psk);
            std::vector<std::uint8_t> frame;
            if (!recvNoise(frame)) return;
            std::vector<std::uint8_t> sh{0x01U};
            sh.insert(sh.end(), cfg.name.begin(), cfg.name.end()); sh.push_back(0U);
            sh.insert(sh.end(), cfg.mac.begin(), cfg.mac.end()); sh.push_back(0U);
            if (!sendNoise(sh)) return;
            if (!recvNoise(frame) || frame.size() < 49U || frame[0] != 0x00U) return;
            auto re = std::span<const std::uint8_t>(frame.data() + 1U, 32U);
            st.mixHash(re); st.mixKey(re);
            std::uint8_t dummy[16]{};
            if (!st.decryptAndHash(std::span<const std::uint8_t>(frame.data() + 33U, frame.size() - 33U), dummy)) {
                const std::uint8_t errFrame[2] = {0x01U, 'E'};
                (void)sendNoise(errFrame);
                return;
            }
            std::array<std::uint8_t, 32> eSk{}, ePub{}, ee{};
            if (!haus_hap_x25519_keygen(eSk.data(), ePub.data())) return;
            st.mixHash(ePub); st.mixKey(ePub);
            if (!haus_hap_x25519_shared(eSk.data(), re.data(), ee.data())) return;
            st.mixKey(ee);
            std::array<std::uint8_t, 49> msg2{};
            msg2[0] = 0x00U;
            std::memcpy(msg2.data() + 1U, ePub.data(), 32U);
            if (!st.encryptAndHash({}, msg2.data() + 33U) || !sendNoise(msg2)) return;
            st.split(rxKey.data(), txKey.data());
        }

        auto sendMsg = [&](std::uint32_t type, std::span<const std::uint8_t> pl) -> bool {
            if (!cfg.useNoise) {
                std::array<std::uint8_t, 16> hdr{};
                PbWriter w{hdr}; w.byte(0x00U); w.varint(pl.size()); w.varint(type);
                return sendAll(fd, hdr.data(), w.pos) && (pl.empty() || sendAll(fd, pl.data(), pl.size()));
            }
            std::vector<std::uint8_t> pt(4U + pl.size());
            pt[0] = static_cast<std::uint8_t>(type >> 8U); pt[1] = static_cast<std::uint8_t>(type & 0xffU);
            pt[2] = static_cast<std::uint8_t>(pl.size() >> 8U); pt[3] = static_cast<std::uint8_t>(pl.size() & 0xffU);
            if (!pl.empty()) std::memcpy(pt.data() + 4U, pl.data(), pl.size());
            std::vector<std::uint8_t> ct(pt.size() + 16U);
            std::uint8_t nonce[12]{}; NoiseState::makeNonce(txN++, nonce);
            if (!haus_hap_aead_encrypt(txKey.data(), nonce, nullptr, 0U, pt.data(), pt.size(), ct.data(), ct.data() + pt.size()))
                return false;
            return sendNoise(ct);
        };
        auto recvMsg = [&](std::uint32_t &type, std::vector<std::uint8_t> &pl) -> bool {
            if (!cfg.useNoise) {
                std::uint8_t pre = 0U;
                if (!recvAll(fd, &pre, 1U) || pre != 0x00U) return false;
                auto rv = [&](std::uint64_t &v) {
                    v = 0U;
                    for (std::uint32_t s = 0U; s < 35U; s += 7U) {
                        std::uint8_t b = 0U; if (!recvAll(fd, &b, 1U)) return false;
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
            std::uint8_t nonce[12]{}; NoiseState::makeNonce(rxN++, nonce);
            if (!haus_hap_aead_decrypt(rxKey.data(), nonce, nullptr, 0U, ct.data(), pt.size(), ct.data() + pt.size(), pt.data()))
                return false;
            type = (static_cast<std::uint32_t>(pt[0]) << 8U) | pt[1];
            const std::size_t len = (static_cast<std::size_t>(pt[2]) << 8U) | pt[3];
            if (4U + len > pt.size()) return false;
            pl.assign(pt.begin() + 4, pt.begin() + 4 + static_cast<std::ptrdiff_t>(len));
            return true;
        };
        auto sendEnt = [&](std::uint32_t msgType, const char *objId, std::uint32_t key, const char *name, std::uint64_t colorModes = 0U) {
            std::array<std::uint8_t, 128> pb{}; PbWriter w{pb};
            w.fieldStr(1U, objId); w.fieldFixed32(2U, key); w.fieldStr(3U, name);
            if (colorModes) w.fieldVarint(12U, colorModes);
            (void)sendMsg(msgType, std::span<const std::uint8_t>(pb.data(), w.pos));
        };

        bool subscribed = false;
        while (!stop.load()) {
            if (dropActive.exchange(false)) break;
            if (subscribed) {
                std::vector<QueuedFrame> batch;
                {
                    std::lock_guard<std::mutex> lk(mu);
                    batch.swap(pendingPush);
                }
                for (const auto &qf : batch)
                    if (!sendMsg(qf.type, qf.payload)) return;
            }
            pollfd p{fd, POLLIN, 0};
            const int r = poll(&p, 1, 15);
            if (r == 0) continue;
            if (r < 0) break;
            std::uint32_t type = 0U;
            std::vector<std::uint8_t> pl;
            if (!recvMsg(type, pl)) break;
            if (type == HAUS_ESPHOME_MSG_HELLO_REQ) {
                std::array<std::uint8_t, 64> pb{}; PbWriter w{pb};
                w.fieldVarint(1U, 1U); w.fieldVarint(2U, 10U); w.fieldStr(4U, cfg.name);
                (void)sendMsg(HAUS_ESPHOME_MSG_HELLO_RESP, std::span<const std::uint8_t>(pb.data(), w.pos));
            } else if (type == HAUS_ESPHOME_MSG_CONNECT_REQ) {
                std::string gotPw;
                std::size_t pos = 0U;
                while (pos < pl.size()) {
                    std::uint64_t tag = 0U; if (!readVarint(pl, pos, tag)) break;
                    if ((tag & 7U) == 2U) {
                        std::uint64_t len = 0U; if (!readVarint(pl, pos, len) || len > pl.size() - pos) break;
                        if ((tag >> 3U) == 1U) gotPw.assign(reinterpret_cast<const char *>(pl.data() + pos), static_cast<std::size_t>(len));
                        pos += static_cast<std::size_t>(len);
                    } else break;
                }
                std::array<std::uint8_t, 16> pb{}; PbWriter w{pb};
                if (!cfg.password.empty() && gotPw != cfg.password) w.fieldVarint(1U, 1U);
                (void)sendMsg(HAUS_ESPHOME_MSG_CONNECT_RESP, std::span<const std::uint8_t>(pb.data(), w.pos));
            } else if (type == HAUS_ESPHOME_MSG_DEVICE_INFO_REQ) {
                std::array<std::uint8_t, 160> pb{}; PbWriter w{pb};
                w.fieldStr(2U, cfg.name); w.fieldStr(3U, cfg.mac);
                if (!cfg.projectName.empty()) { w.fieldStr(10U, cfg.projectName); w.fieldStr(11U, "1.0.0"); }
                (void)sendMsg(HAUS_ESPHOME_MSG_DEVICE_INFO_RESP, std::span<const std::uint8_t>(pb.data(), w.pos));
            } else if (type == HAUS_ESPHOME_MSG_LIST_ENTITIES_REQ) {
                if (cfg.includeCamera) sendEnt(HAUS_ESPHOME_MSG_LIST_CAMERA, "front_cam", 999U, "Front Camera");
                if (cfg.includeAllEntities) {
                    sendEnt(HAUS_ESPHOME_MSG_LIST_SWITCH, "relay_1", 101U, "Living Switch");
                    sendEnt(HAUS_ESPHOME_MSG_LIST_LIGHT, "ceiling_light", 102U, "Ceiling Light", 0x0CU);
                    sendEnt(HAUS_ESPHOME_MSG_LIST_SENSOR, "room_temp", 103U, "Room Temp");
                    sendEnt(HAUS_ESPHOME_MSG_LIST_BINARY_SENSOR, "door_contact", 104U, "Door Contact");
                    sendEnt(HAUS_ESPHOME_MSG_LIST_FAN, "desk_fan", 105U, "Desk Fan");
                    sendEnt(HAUS_ESPHOME_MSG_LIST_CLIMATE, "ac_unit", 106U, "AC Unit");
                    sendEnt(HAUS_ESPHOME_MSG_LIST_COVER, "living_blind", 107U, "Living Blind");
                    sendEnt(HAUS_ESPHOME_MSG_LIST_BUTTON, "doorbell_btn", 108U, "Doorbell Button");
                    sendEnt(HAUS_ESPHOME_MSG_LIST_LOCK, "patio_lock", 109U, "Patio Lock");
                    if (cfg.projectName == "haus.foxyir") {
                        sendEnt(HAUS_ESPHOME_MSG_LIST_TEXT_SENSOR, "ir_received", 110U, "FoxyIR Receiver");
                        sendEnt(HAUS_ESPHOME_MSG_LIST_TEXT, "ir_transmit", 111U, "FoxyIR Transmitter");
                    }
                }
                (void)sendMsg(HAUS_ESPHOME_MSG_LIST_DONE, {});
            } else if (type == HAUS_ESPHOME_MSG_SUBSCRIBE_STATES_REQ) {
                subscribed = true;
            } else if (type == HAUS_ESPHOME_MSG_PING_REQ) {
                ++pings;
                (void)sendMsg(HAUS_ESPHOME_MSG_PING_RESP, {});
            } else if (type == HAUS_ESPHOME_MSG_DISCONNECT_REQ) {
                (void)sendMsg(HAUS_ESPHOME_MSG_DISCONNECT_RESP, {});
                break;
            } else if (type == HAUS_ESPHOME_MSG_SWITCH_CMD) ++switchCmds;
            else if (type == HAUS_ESPHOME_MSG_LIGHT_CMD) ++lightCmds;
            else if (type == HAUS_ESPHOME_MSG_COVER_CMD) ++coverCmds;
            else if (type == HAUS_ESPHOME_MSG_FAN_CMD) ++fanCmds;
            else if (type == HAUS_ESPHOME_MSG_CLIMATE_CMD) ++climateCmds;
            else if (type == HAUS_ESPHOME_MSG_LOCK_CMD) ++lockCmds;
            else if (type == HAUS_ESPHOME_MSG_BUTTON_CMD) ++buttonCmds;
            else if (type == HAUS_ESPHOME_MSG_TEXT_CMD) {
                ++irTxCmds;
                std::size_t pos = 0U;
                while (pos < pl.size()) {
                    std::uint64_t tag = 0U; if (!readVarint(pl, pos, tag)) break;
                    const auto f = static_cast<std::uint32_t>(tag >> 3U), w = static_cast<std::uint32_t>(tag & 7U);
                    if (w == 5U && pos + 4U <= pl.size()) pos += 4U;
                    else if (w == 2U) {
                        std::uint64_t len = 0U; if (!readVarint(pl, pos, len) || len > pl.size() - pos) break;
                        if (f == 2U) {
                            std::lock_guard<std::mutex> lk(mu);
                            lastIrTx.assign(reinterpret_cast<const char *>(pl.data() + pos), static_cast<std::size_t>(len));
                        }
                        pos += static_cast<std::size_t>(len);
                    } else break;
                }
            }
        }
    }
};

} // namespace haus::esphome_test

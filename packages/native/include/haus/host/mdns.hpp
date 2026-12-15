/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Host profile of the mDNS / DNS-SD parser (Phase 78 §5.4): hubs keep whole names (up to 255
 * characters), whole TXT keys and values and as many items and addresses as their limits allow.
 * Same algorithm as the embedded record (haus/net/mdns.hpp).
 */

#pragma once

#include "haus/net/mdns.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace haus::mdns {

class HostService {
  public:
    struct Item {
        std::string key;
        std::string value;
    };

    explicit HostService(std::size_t maxTxt = 64U, std::size_t maxAddrs = 16U) : maxTxt_(maxTxt), maxAddrs_(maxAddrs) {}

    void clear() {
        name_.fill('\0');
        target_.fill('\0');
        port_ = 0U;
        txt_.clear();
        addrs_.clear();
    }
    std::span<char> serviceName() { return name_; }
    std::span<char> targetHost() { return target_; }
    void setPort(std::uint16_t port) { port_ = port; }
    std::uint16_t port() const { return port_; }
    bool txtFull() const { return txt_.size() >= maxTxt_; }
    void addTxt(Bytes key, Bytes value) {
        txt_.push_back(Item{std::string(key.begin(), key.end()), std::string(value.begin(), value.end())});
    }
    bool addrsFull() const { return addrs_.size() >= maxAddrs_; }
    void addAddr(const haus_net_addr_t &addr) { addrs_.push_back(addr); }
    std::span<haus_net_addr_t> addrs() { return addrs_; }

    std::string_view name() const { return name_.data(); }
    std::string_view target() const { return target_.data(); }
    const std::vector<Item> &txt() const { return txt_; }

    /** Value of the first key equal to `key` ignoring ASCII case. */
    std::optional<std::string_view> find(std::string_view key) const {
        for (const Item &item : txt_) {
            if (item.key.size() != key.size()) continue;
            bool same = true;
            for (std::size_t i = 0; i < key.size() && same; ++i)
                same = detail::lower(item.key[i]) == detail::lower(key[i]);
            if (same) return std::string_view{item.value};
        }
        return std::nullopt;
    }

  private:
    std::array<char, 256> name_{};
    std::array<char, 256> target_{};
    std::uint16_t port_ = 0U;
    std::vector<Item> txt_;
    std::vector<haus_net_addr_t> addrs_;
    std::size_t maxTxt_;
    std::size_t maxAddrs_;
};

static_assert(Sink<HostService>);

} // namespace haus::mdns

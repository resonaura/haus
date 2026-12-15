/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Host profile of the HTTP client core: a response of any configured size and a body without
 * the embedded 4 KiB record, through the same exchange and parser.
 */

#pragma once

#include "haus/net/http.hpp"

#include <cstddef>
#include <span>
#include <string_view>
#include <vector>

namespace haus::http {

class HostExchange {
  public:
    /** Reads responses of up to `maxResponse` bytes and keeps whole bodies. */
    explicit HostExchange(std::size_t maxResponse) : raw_(maxResponse + 1U), body_(maxResponse + 1U) {}

    template <Stream S> bool run(S &s, std::span<const char> head, std::span<const char> body) {
        std::size_t got = 0U;
        status_ = 0;
        bodyLen_ = 0U;
        if (!exchange(s, head, body, raw_, got)) return false;
        return parseResponse(std::span<const char>(raw_).first(got), status_, body_, bodyLen_);
    }

    int status() const { return status_; }
    std::string_view body() const { return {body_.data(), bodyLen_}; }

  private:
    std::vector<char> raw_;
    std::vector<char> body_;
    int status_ = 0;
    std::size_t bodyLen_ = 0U;
};

} // namespace haus::http

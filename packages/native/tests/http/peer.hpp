/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Peers of the HTTP differential test: the shared TLS peer (net/tls.hpp) and the loopback
 * HTTP server (net/server.hpp) for requests over plain sockets.
 */

#pragma once

#include "../net/server.hpp"
#include "../net/tls.hpp"

namespace httptest {

using nettest::Listener;
using nettest::Server;
using nettest::Tls;

} // namespace httptest

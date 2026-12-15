/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Network I/O platform interface: what a platform supplies so the portable core can open a TCP
 * connection and move bytes. `platform/posix` implements it over BSD sockets, which also serves
 * ESP-IDF through lwIP. The portable core checks the network policy before it opens anything:
 * call haus_net_tcp_connect (haus/net/http.h), not these functions, from protocol code.
 */

#ifndef HAUS_PLATFORM_NET_H
#define HAUS_PLATFORM_NET_H

#include <stddef.h>
#include <stdint.h>

#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Opens a TCP connection with send and receive timeouts; returns a descriptor, or -1. */
int haus_platform_tcp_open(const haus_net_addr_t *addr, uint32_t timeout_ms);
/** Sends up to `len` bytes; returns how many, or a value <= 0 on failure. Retries interruptions. */
int haus_platform_send(int fd, const uint8_t *buf, size_t len);
/** Receives up to `cap` bytes; returns how many, 0 at the end of the stream, < 0 on failure. */
int haus_platform_recv(int fd, uint8_t *buf, size_t cap);
void haus_platform_close(int fd);

#ifdef __cplusplus
}
#endif

#endif

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Network I/O platform interface: what a platform supplies so the portable core can open a TCP
 * connection or a UDP socket and move bytes. `platform/posix` implements it over BSD sockets, which also serves
 * ESP-IDF through lwIP. The portable core checks the network policy before it opens anything:
 * call haus_net_tcp_connect (haus/net/http.h), not these functions, from protocol code; the UDP
 * drivers check it in haus/net/lan.h.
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
/** Waits up to `timeout_ms` for `fd` to become readable: 1 readable, 0 timed out, -1 on error. */
int haus_platform_wait_readable(int fd, uint32_t timeout_ms);
/** Opens a UDP socket for `addr`'s family, with a receive timeout (0: none); -1 on failure. */
int haus_platform_udp_open(const haus_net_addr_t *addr, uint32_t timeout_ms);
/** Sends one datagram to `addr`; returns its length, or a value <= 0 on failure. */
int haus_platform_udp_send(int fd, const haus_net_addr_t *addr, const uint8_t *buf, size_t len);
/**
 * Receives one datagram from any sender; a longer one is cut to `cap`. Returns its length, which
 * is 0 for an empty one, or < 0 on failure or timeout.
 */
int haus_platform_udp_recv(int fd, uint8_t *buf, size_t cap);
/** Closes a TCP or UDP descriptor. */
void haus_platform_close(int fd);

#ifdef __cplusplus
}
#endif

#endif

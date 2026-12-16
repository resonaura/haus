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

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "haus/policy.h"

#ifdef __cplusplus
extern "C" {
#endif

#ifdef _WIN32
typedef uintptr_t haus_socket_t;
#define HAUS_INVALID_SOCKET (~(haus_socket_t)0U)
static inline bool haus_socket_valid(haus_socket_t s) { return s != HAUS_INVALID_SOCKET; }
#else
typedef int haus_socket_t;
#define HAUS_INVALID_SOCKET (-1)
static inline bool haus_socket_valid(haus_socket_t s) { return s >= 0; }
#endif

/** Opens a TCP connection with send and receive timeouts; returns a handle, or HAUS_INVALID_SOCKET. */
haus_socket_t haus_platform_tcp_open(const haus_net_addr_t *addr, uint32_t timeout_ms);
/** Sends up to `len` bytes; returns how many, or a value <= 0 on failure. Retries interruptions. */
int haus_platform_send(haus_socket_t fd, const uint8_t *buf, size_t len);
/** Receives up to `cap` bytes; returns how many, 0 at the end of the stream, < 0 on failure. */
int haus_platform_recv(haus_socket_t fd, uint8_t *buf, size_t cap);
/** Waits up to `timeout_ms` for `fd` to become readable: 1 readable, 0 timed out, -1 on error. */
int haus_platform_wait_readable(haus_socket_t fd, uint32_t timeout_ms);
/** Opens a UDP socket for `addr`'s family, with a receive timeout (0: none); HAUS_INVALID_SOCKET on failure. */
haus_socket_t haus_platform_udp_open(const haus_net_addr_t *addr, uint32_t timeout_ms);
/** Sends one datagram to `addr`; returns its length, or a value <= 0 on failure. */
int haus_platform_udp_send(haus_socket_t fd, const haus_net_addr_t *addr, const uint8_t *buf, size_t len);
/**
 * Receives one datagram from any sender; a longer one is cut to `cap`. Returns its length, which
 * is 0 for an empty one, or < 0 on failure or timeout.
 */
int haus_platform_udp_recv(haus_socket_t fd, uint8_t *buf, size_t cap);
/** Closes a TCP or UDP socket handle. */
void haus_platform_close(haus_socket_t fd);

#ifdef __cplusplus
}
#endif

#endif

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
#pragma once

#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>

/**
 * Accepts for a device that a test plays. What it sends in two pieces leaves at once: Linux would
 * hold the second one back for the acknowledgement of the first, which takes 40 ms, and a test that
 * waited that long found nothing.
 */
inline int acceptAtOnce(int listener) {
    const int fd = accept(listener, nullptr, nullptr);
    const int on = 1;
    if (fd >= 0) (void)setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
    return fd;
}

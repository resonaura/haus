/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import net from 'node:net';

const loopbackRtspPattern = /^rtsp:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(\/[^\s]*)$/i;
const codecCache = new Map<string, boolean>();
const MAX_CACHE_ENTRIES = 64;

function remember(url: string, value: boolean): boolean {
  if (codecCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = codecCache.keys().next().value;
    if (oldest !== undefined) codecCache.delete(oldest);
  }
  codecCache.set(url, value);
  return value;
}

/**
 * Inspect a local loopback RTSP SDP via a single DESCRIBE (~5ms) to confirm native H.264 video
 * eligible for zero-transcode passthrough into Apple HomeKit SRTP.
 */
export async function probeLoopbackH264(rtspUrl: string, timeoutMs = 250): Promise<boolean> {
  const cached = codecCache.get(rtspUrl);
  if (cached !== undefined) return cached;
  const match = loopbackRtspPattern.exec(rtspUrl);
  if (!match) return false;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;

  return new Promise<boolean>((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    let settled = false;
    let buffer = '';
    const finish = (eligible: boolean, cacheResult: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(cacheResult ? remember(rtspUrl, eligible) : eligible);
    };
    const timer = setTimeout(() => finish(false, false), timeoutMs);
    timer.unref();
    socket.on('error', () => finish(false, false));
    socket.on('close', () => finish(false, false));
    socket.on('connect', () => {
      socket.write(`DESCRIBE ${rtspUrl} RTSP/1.0\r\nCSeq: 1\r\nAccept: application/sdp\r\n\r\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      if (buffer.length > 16384) {
        finish(false, false);
        return;
      }
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const headers = buffer.slice(0, headerEnd);
      const lengthMatch = /Content-Length:\s*(\d+)/i.exec(headers);
      const bodyLen = lengthMatch ? Number(lengthMatch[1]) : 0;
      const body = buffer.slice(headerEnd + 4);
      if (bodyLen > 0 && Buffer.byteLength(body, 'utf8') < bodyLen) return;
      const isH264 =
        /a=rtpmap:\d+\s+H264\/90000/i.test(body) &&
        !/a=rtpmap:\d+\s+(?:H265|HEVC)\/90000/i.test(body);
      finish(isH264, true);
    });
  });
}

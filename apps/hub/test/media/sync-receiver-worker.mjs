/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

// Independent OS receiver process for multi-process production synchronization verification.
import { createInterface } from 'node:readline';
import {
  HausMediaTransportServer,
  HausWirePacketKind,
  bytesLEToFloat32,
} from '../../../../packages/media/dist/index.js';

const sessionId = process.env.WORKER_SESSION_ID || 'rx-worker';
const sharedSecret = process.env.WORKER_SECRET || 'secret';
let bufferLatencyMs = Number(process.env.WORKER_BUFFER_MS || '40');
let telemetryEnabled = process.env.WORKER_TELEMETRY_ENABLED !== '0';

let renderedFrames = 0;
let lastPtsUs = 0;
let lastFrameCount = 0;
let lastReply = null;
let lastTelemetrySentMs = 0;
let clockProbesSeen = 0;
let audioFramesSeen = 0;
const impulseLog = [];

const server = new HausMediaTransportServer({
  sessionId,
  sharedSecret,
  host: '127.0.0.1',
  port: 0,
  onFrame: (frame, reply) => {
    lastReply = reply;
    if (frame.kind === HausWirePacketKind.AudioPcm) {
      audioFramesSeen += 1;
      const pcm = bytesLEToFloat32(frame.payload);
      const frames = Math.floor(pcm.length / 2);
      const ptsUs = Number(frame.ptsUs);
      lastPtsUs = ptsUs;
      lastFrameCount = frames;

      // Detect sharp waveform impulse peaks (> 0.5) to prove actual emitted PCM timing changed!
      for (let f = 0; f < frames; f++) {
        if (Math.abs(pcm[f * 2] || 0) > 0.5) {
          impulseLog.push({
            rxSampleIndex: renderedFrames + f,
            framePtsUs: ptsUs,
            rxTimeMs: performance.now(),
            bufferLatencyMs,
          });
          break;
        }
      }
      renderedFrames += frames;

      const nowMs = Date.now();
      if (telemetryEnabled && nowMs - lastTelemetrySentMs >= 60) {
        lastTelemetrySentMs = nowMs;
        const presentedPtsUs = Math.max(0, Math.round(ptsUs - bufferLatencyMs * 1000));
        reply({
          kind: HausWirePacketKind.ControlJson,
          flags: 0,
          ptsUs: BigInt(presentedPtsUs),
          payload: Buffer.from(
            JSON.stringify({
              type: 'presentation-telemetry',
              renderedFrames,
              queuedFrames: Math.round((bufferLatencyMs / 1000) * 48000),
              outputLatencyMs: bufferLatencyMs,
              presentedPtsUs,
              receiverTimeUs: Math.round(performance.now() * 1000),
              underruns: 0,
              overruns: 0,
              sampleRate: 48000,
              isHardwareDacTimestamp: true,
            }),
            'utf8',
          ),
        });
      }
    } else if (frame.kind === HausWirePacketKind.ControlJson) {
      clockProbesSeen += 1;
    }
  },
});

const bound = await server.start();
process.stdout.write(`${JSON.stringify({ type: 'ready', host: bound.host, port: bound.port })}\n`);

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  try {
    const msg = JSON.parse(line);
    if (msg.cmd === 'setBufferMs' && typeof msg.value === 'number') {
      bufferLatencyMs = msg.value;
    } else if (msg.cmd === 'setTelemetry' && typeof msg.enabled === 'boolean') {
      telemetryEnabled = msg.enabled;
    } else if (msg.cmd === 'stats') {
      process.stdout.write(
        `${JSON.stringify({
          type: 'stats',
          renderedFrames,
          audioFramesSeen,
          clockProbesSeen,
          lastPtsUs,
          lastFrameCount,
          bufferLatencyMs,
          impulseLog,
          hasReply: Boolean(lastReply),
        })}\n`,
      );
    } else if (msg.cmd === 'stop') {
      void server.stop().finally(() => process.exit(0));
    }
  } catch {
    // Ignore malformed control command
  }
});

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { decodeVideoFrames } from '../../src/pipeline/video.js';
import { openAudioOutput, type PlaybackAudioState } from '../../src/audio/output.js';
import { NativeCameraMedia } from '../../src/stream/native.js';
import { binary } from '../support/native/worker.js';
import { freeTcpPort } from '../support/native/ports.js';
import { stopProcess } from '../support/process.js';

it(
  'streams direct C++ MPEG-TS mid-GOP with sub-second first decoded frame and live audio',
  { skip: !binary, timeout: 25000 },
  async () => {
    const runtime = new MediaRuntime();
    const logs: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const engine = new NativeCameraMedia('', {
      runtime,
      binary,
      log: (event, fields) => logs.push({ event, fields }),
    });
    const lifetime = new AbortController();
    const rtspPort = await freeTcpPort();
    const sourceId = randomUUID();
    const sourceRtsp = `rtsp://127.0.0.1:${rtspPort}/${sourceId}`;
    let cameraSource: ReturnType<MediaRuntime['spawn']> | undefined;

    const decoderChildren: ReturnType<MediaRuntime['spawn']>[] = [];
    const clientRuntime = new (class extends MediaRuntime {
      override spawn(...args: Parameters<MediaRuntime['spawn']>) {
        const child = super.spawn(...args);
        decoderChildren.push(child);
        return child;
      }
    })();

    const server = createServer((_req, res) => {
      void (async () => {
        const stream = await engine.openTransportStream(sourceId, lifetime.signal);
        if (!stream) {
          res.writeHead(503).end();
          return;
        }
        res.socket?.setNoDelay(true);
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store' });
        await pipeline(stream, res, { signal: lifetime.signal });
      })().catch(() => res.destroy());
    });

    try {
      await engine.initialize('127.0.0.1');

      // Feed engine directly via a real FFmpeg producer emitting a 3-second H.264 GOP + 16kHz AAC.
      const ports = await import('../../src/stream/native-ports.js').then((m) =>
        m.reserveSessionPorts(),
      );
      await ports.release();
      const session = {
        id: sourceId,
        cameraId: 'camera.test_fast_ts',
        sourceKind: 'rtsp',
        source: sourceRtsp,
        startedAt: Date.now(),
        rtspPort: ports.rtspPort,
        videoPort: ports.videoPort,
        audioPort: ports.audioPort,
        opusAudioPort: ports.opusAudioPort,
        viewers: new Set<string>(),
        stopped: false,
        restarts: 0,
        mediaReadyAt: 0,
        readyPromise: Promise.resolve(),
      };
      session.readyPromise = new Promise<void>((resolve) => {
        (session as { readyResolve?: () => void }).readyResolve = resolve;
      });
      engine.sessions.set(sourceId, session);
      await engine.command(
        {
          cmd: 'start_relay',
          did: sourceId,
          rtsp_port: session.rtspPort,
          rtp_port: session.videoPort,
          audio_rtp_port: session.audioPort,
          opus_audio_rtp_port: session.opusAudioPort,
          rtsp_path: sourceId,
        },
        'relay_started',
      );
      cameraSource = runtime.spawn(
        'ffmpeg',
        [
          '-v',
          'error',
          '-re',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=1280x720:rate=15',
          '-re',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=880:sample_rate=16000',
          '-map',
          '0:v:0',
          '-an',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-tune',
          'zerolatency',
          '-g',
          '45',
          '-keyint_min',
          '45',
          '-sc_threshold',
          '0',
          '-bsf:v',
          'dump_extra=freq=keyframe',
          '-f',
          'rtp',
          '-payload_type',
          '96',
          `rtp://127.0.0.1:${session.videoPort}?pkt_size=1200`,
          '-map',
          '1:a:0',
          '-vn',
          '-c:a',
          'aac',
          '-profile:a',
          'aac_low',
          '-ar',
          '16000',
          '-ac',
          '1',
          '-b:a',
          '32k',
          '-f',
          'rtp',
          '-payload_type',
          '97',
          `rtp://127.0.0.1:${session.audioPort}?pkt_size=1200`,
        ],
        { stdio: 'ignore' },
      );

      await engine.waitUntilReady(session);
      // Advance 1.2s deep into the 3-second GOP (1.8s away from the next camera IDR!).
      await delay(1200);

      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('No listener.');

      const audioStates: PlaybackAudioState[] = [];
      const openStarted = performance.now();
      const frames = decodeVideoFrames(clientRuntime, {
        source: new URL(`http://127.0.0.1:${addr.port}/live.ts`),
        signal: lifetime.signal,
        live: true,
        discardPreroll: true,
        audio: {
          controls: () => ({ muted: true, volume: 0 }),
          onState: (state) => audioStates.push(state),
          output: (rt, sig, mode) => openAudioOutput(rt, sig, { synthetic: true, ...mode }),
        },
      });

      let firstFrameMs = 0;
      const images = new Set<string>();
      let count = 0;
      try {
        for await (const frame of frames) {
          if (!firstFrameMs) firstFrameMs = performance.now() - openStarted;
          expect([frame.width, frame.height]).toEqual([1280, 720]);
          images.add(Buffer.from(frame.pixels.subarray(0, 4096)).toString('base64'));
          if (++count >= 12) break;
        }
      } finally {
        lifetime.abort();
        await frames.return(undefined);
      }

      // Must deliver the first decoded frame WELL BEFORE the next IDR (~1800ms away)!
      expect(firstFrameMs).toBeGreaterThan(0);
      expect(firstFrameMs).toBeLessThan(900);
      expect(count).toBe(12);
      expect(images.size).toBeGreaterThanOrEqual(5);
      expect(audioStates).toContain('available');
      expect(
        logs.some(
          (entry) =>
            entry.event === 'camera_transport_opened' && entry.fields.mode === 'native-mpegts',
        ),
      ).toBe(true);
      // Only the client decoder FFmpeg + synthetic audio output spawned (zero server remux FFmpeg!).
      expect(decoderChildren.length).toBe(2);
    } finally {
      lifetime.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.all([stopProcess(cameraSource), ...decoderChildren.map(stopProcess)]);
      await engine.stop();
    }
  },
);

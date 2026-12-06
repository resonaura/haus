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
import { cameraTransportStream } from '../../src/stream/continuous.js';
import { nativeWorker, binary } from '../support/native/worker.js';
import { freeTcpPort, freeUdpPort } from '../support/native/ports.js';
import { stopProcess } from '../support/process.js';

it('rejects upstream credentials and non-loopback sources before spawning a transport', () => {
  for (const source of [
    'rtsp://camera.local/live',
    'rtsp://user:secret@127.0.0.1:8554/live',
    'http://127.0.0.1:8554/live',
  ]) {
    expect(() =>
      cameraTransportStream(new MediaRuntime(), source, new AbortController().signal),
    ).toThrow('Invalid local camera relay.');
  }
});

it(
  'remuxes the existing native RTSP relay to continuous MPEG-TS and decodes original moving video',
  { skip: !binary, timeout: 20000 },
  async () => {
    const native = nativeWorker();
    const runtime = new MediaRuntime();
    const lifetime = new AbortController();
    let source: ReturnType<MediaRuntime['spawn']> | undefined;
    const children: ReturnType<MediaRuntime['spawn']>[] = [];
    const measured = new (class extends MediaRuntime {
      override spawn(...args: Parameters<MediaRuntime['spawn']>) {
        const child = super.spawn(...args);
        children.push(child);
        return child;
      }
    })();
    const [rtspPort, videoPort, audioPort] = await Promise.all([
      freeTcpPort(),
      freeUdpPort(),
      freeUdpPort(),
    ]);
    const id = randomUUID();
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'video/mp2t' });
      void pipeline(
        cameraTransportStream(measured, `rtsp://127.0.0.1:${rtspPort}/${id}`, lifetime.signal),
        response,
      ).catch(() => response.destroy());
    });
    try {
      await native.waitFor('ready');
      native.send({
        cmd: 'start_relay',
        did: id,
        rtsp_port: rtspPort,
        rtp_port: videoPort,
        audio_rtp_port: audioPort,
        rtsp_path: id,
      });
      await native.waitFor('relay_started');
      source = runtime.spawn(
        'ffmpeg',
        [
          '-v',
          'error',
          '-re',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=1280x720:rate=30',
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
          '30',
          '-bsf:v',
          'dump_extra=freq=keyframe',
          '-f',
          'rtp',
          '-payload_type',
          '96',
          `rtp://127.0.0.1:${videoPort}?pkt_size=1200`,
          '-map',
          '1:a:0',
          '-vn',
          '-c:a',
          'aac',
          '-ar',
          '16000',
          '-ac',
          '1',
          '-f',
          'rtp',
          '-payload_type',
          '97',
          `rtp://127.0.0.1:${audioPort}?pkt_size=1200`,
        ],
        { stdio: 'ignore' },
      );
      await native.waitFor('relay_ready');
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No listener.');
      const audioStates: PlaybackAudioState[] = [];
      const frames = decodeVideoFrames(measured, {
        source: new URL(`http://127.0.0.1:${address.port}/live.ts`),
        signal: lifetime.signal,
        live: true,
        discardPreroll: true,
        audio: {
          controls: () => ({ muted: true, volume: 0 }),
          onState: (state) => audioStates.push(state),
          output: (runtime, signal, mode) =>
            openAudioOutput(runtime, signal, { synthetic: true, ...mode }),
        },
      });
      const images = new Set<string>();
      let count = 0;
      let started = 0;
      try {
        for await (const frame of frames) {
          expect([frame.width, frame.height]).toEqual([1280, 720]);
          images.add(Buffer.from(frame.pixels.subarray(0, 4096)).toString('base64'));
          if (!started) started = performance.now();
          if (++count === 35) break;
          // A stalled UI must not force playback to catch up through its old decoded frames.
          if (count === 5) await delay(200);
        }
        expect(count).toBe(35);
        expect(images.size).toBeGreaterThan(5);
        expect((count - 1) / ((performance.now() - started) / 1000)).toBeGreaterThan(20);
        expect(audioStates).toContain('available');
      } finally {
        lifetime.abort();
        await frames.return(undefined);
      }
    } finally {
      lifetime.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.all([stopProcess(source), ...children.map(stopProcess)]);
      await native.close();
    }
    expect(children.length).toBe(3);
    expect(children.every((child) => child.exitCode !== null || child.signalCode !== null)).toBe(
      true,
    );
  },
);

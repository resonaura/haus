/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { onTestFinished, test } from 'vitest';
import { probeMedia, runMediaProcess, MediaRuntime } from '@haus/media/pipeline';
import { spawnHomeKitSnapshot, spawnHomeKitStream, spawnHomeKitTalkback } from '@haus/media/stream';
import type {
  MediaContext,
  PacketReply,
  PrepareReply,
  RecordingSettings,
} from '../src/contracts.js';
import { lanTargetIp, selectHomeKitLanAddress } from '../src/camera/net.js';
import { probeLoopbackH264 } from '../src/camera/rtsp-probe.js';
import { HomeKitMedia } from '../src/media.js';

async function videoOnlyFixture(): Promise<{
  root: string;
  media: HomeKitMedia;
  context: MediaContext;
}> {
  const root = await mkdtemp(join(tmpdir(), 'haus-homekit-video-only-'));
  const file = join(root, 'video-only.mp4');
  await runMediaProcess('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=15',
    '-t',
    '2',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '1',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '15',
    '-an',
    '-y',
    file,
  ]);
  const context: MediaContext = {
    owner: 'fixture-homekit-owner-videoonly',
    cameraId: 'camera.video_only',
    sessionId: randomUUID(),
    address: '127.0.0.1',
  };
  const media = new HomeKitMedia({
    input: async () => file,
    inputProfile: { realtime: true, loop: true },
    rtpPortRange: [0, 0],
    maxEncoders: 3,
  });
  onTestFinished(async () => {
    await media.stop();
    await rm(root, { recursive: true, force: true });
  });
  return { root, media, context };
}

async function waitFor(predicate: () => boolean, timeout = 12000): Promise<void> {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (predicate()) return;
    await delay(50);
  }
  throw Error('Fixture did not become ready');
}

test(
  'video-only camera streams live SRTP with silent OPUS fallback and positive 31-bit SSRCs',
  { timeout: 30000 },
  async () => {
    const { media, context } = await videoOnlyFixture();
    const videoSocket = dgram.createSocket('udp4');
    const audioSocket = dgram.createSocket('udp4');
    onTestFinished(() => {
      try {
        videoSocket.close();
      } catch {}
      try {
        audioSocket.close();
      } catch {}
    });
    videoSocket.bind(0, '127.0.0.1');
    audioSocket.bind(0, '127.0.0.1');
    await Promise.all([once(videoSocket, 'listening'), once(audioSocket, 'listening')]);
    const crypto = () => ({
      srtpCryptoSuite: 0,
      key: randomBytes(16).toString('hex'),
      salt: randomBytes(14).toString('hex'),
    });
    const sessionID = randomUUID();
    const prepared = (await media.command({
      ...context,
      action: 'prepare',
      request: {
        sessionID,
        targetAddress: '127.0.0.1',
        video: { ...crypto(), port: (videoSocket.address() as AddressInfo).port },
        audio: { ...crypto(), port: (audioSocket.address() as AddressInfo).port },
      },
    })) as PrepareReply;
    assert.ok(prepared.video.ssrc > 0 && prepared.video.ssrc <= 0x7fffffff);
    assert.ok(prepared.audio.ssrc > 0 && prepared.audio.ssrc <= 0x7fffffff);

    let videoPackets = 0;
    let audioPackets = 0;
    videoSocket.on('message', (data) => {
      if ((data[1]! & 127) === 99) videoPackets++;
    });
    audioSocket.on('message', (data) => {
      if ((data[1]! & 127) === 110) audioPackets++;
    });

    await media.command({
      ...context,
      action: 'start',
      request: {
        sessionID,
        video: {
          width: 640,
          height: 360,
          fps: 15,
          profile: 1,
          level: 0,
          max_bit_rate: 500,
          mtu: 1378,
          pt: 99,
        },
        audio: { codec: 'OPUS', sample_rate: 24, max_bit_rate: 24, packet_time: 20, pt: 110 },
      },
    });
    await waitFor(() => videoPackets >= 5 && audioPackets >= 5, 10000);
    await media.command({ ...context, action: 'stop', sessionID });
  },
);

test(
  'video-only camera HKSV recorder falls back to -an when audio is enabled, accepts bps bitrate, and waits on open',
  { timeout: 30000 },
  async () => {
    const { root, media, context } = await videoOnlyFixture();
    const configuration: RecordingSettings = {
      video: { width: 640, height: 360, fps: 15, bitrate: 500, profile: 1, level: 0 },
      fragmentLength: 1000,
      prebufferLength: 4000,
      audio: true,
      audioRate: 16000,
      audioBitrate: 32000, // bps sent by some HomeHubs
    };
    await media.command({ ...context, action: 'configure', configuration, generation: 1 });
    // Calling open immediately while prebuffer warms waits until fallback initialization + fragment exist.
    const opened = (await media.command({ ...context, action: 'open' })) as PacketReply;
    assert.ok(opened.data);
    const next = (await media.command({
      ...context,
      action: 'next',
      readerId: opened.readerId,
      cursor: opened.cursor,
    })) as PacketReply;
    assert.ok(next.data);
    const outFile = join(root, 'hksv-video-only.mp4');
    await writeFile(
      outFile,
      Buffer.concat([Buffer.from(opened.data, 'base64'), Buffer.from(next.data, 'base64')]),
    );
    const info = await probeMedia(outFile);
    assert.equal(info.videoCodec, 'h264');
    assert.equal(info.audioCodec, undefined);
    await media.command({ ...context, action: 'close', readerId: opened.readerId });
  },
);

test('LAN target IP policy accepts link-local/ULA IPv6 and rejects public IPs; LAN address skips virtual bridges', async () => {
  assert.equal(lanTargetIp('192.168.1.42'), true);
  assert.equal(lanTargetIp('fe80::1234:5678:9abc:def0'), true);
  assert.equal(lanTargetIp('fe80::1%en0'), true);
  assert.equal(lanTargetIp('fd12:3456::1'), true);
  assert.equal(lanTargetIp('8.8.8.8'), false);
  assert.equal(lanTargetIp('2001:4860:4860::8888'), false);

  const selected = selectHomeKitLanAddress(undefined, {
    bridge100: [
      {
        address: '192.168.64.1',
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:01',
        internal: false,
        cidr: '192.168.64.1/24',
      },
    ],
    utun0: [
      {
        address: '10.8.0.2',
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:02',
        internal: false,
        cidr: '10.8.0.2/24',
      },
    ],
    en0: [
      {
        address: '192.168.1.50',
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:03',
        internal: false,
        cidr: '192.168.1.50/24',
      },
    ],
  });
  assert.equal(selected, '192.168.1.50');

  const media = new HomeKitMedia({
    input: async () => '/dev/null',
    rtpPortRange: [0, 0],
  });
  onTestFinished(async () => {
    await media.stop();
  });
  const crypto = () => ({
    port: 50000,
    srtpCryptoSuite: 0,
    key: randomBytes(16).toString('hex'),
    salt: randomBytes(14).toString('hex'),
  });
  await assert.rejects(
    media.command({
      owner: 'fixture-homekit-owner-publicip',
      cameraId: 'camera.public_reject',
      sessionId: randomUUID(),
      address: '127.0.0.1',
      action: 'prepare',
      request: {
        sessionID: randomUUID(),
        targetAddress: '8.8.8.8',
        video: crypto(),
        audio: crypto(),
      },
    }),
    /invalid_homekit_session/,
  );
});

test('live RTSP stream, snapshot, and talkback preserve cached IDR, copy H.264, and floor 299k bitrate', async () => {
  let streamArgs: string[] = [];
  let copyArgs: string[] = [];
  let snapArgs: string[] = [];
  let talkArgs: string[] = [];
  const runtime = new MediaRuntime({
    tools: { ffmpeg: '/usr/bin/ffmpeg' },
    spawnProcess: ((_file: string, args?: readonly string[]) => {
      const list = [...(args ?? [])];
      if (list.includes('sdp')) talkArgs = list;
      else if (list.includes('image2pipe')) snapArgs = list;
      else if (list.includes('copy')) copyArgs = list;
      else streamArgs = list;
      throw Error('fixture_intercepted');
    }) as unknown as NonNullable<ConstructorParameters<typeof MediaRuntime>[0]>['spawnProcess'],
  });

  const baseProfile = {
    source: 'rtsp://127.0.0.1:41234/session-1',
    video: { width: 1280, height: 720, fps: 30, bitrate: 299, profile: 1, level: 2 },
    videoOutput: {
      payloadType: 99,
      ssrc: 1001,
      key: '0123456789abcdef0123456789abcdef',
      salt: '0123456789abcdef0123456789ab',
      port: 40000,
      packetSize: 1378,
    },
    audioOutput: {
      payloadType: 110,
      ssrc: 1002,
      key: '0123456789abcdef0123456789abcdef',
      salt: '0123456789abcdef0123456789ab',
      port: 40002,
      packetSize: 400,
    },
    audio: { codec: 'opus' as const, sampleRate: 24000, bitrate: 24, packetTime: 20 },
    microphoneVolume: 1,
  };

  assert.throws(() => spawnHomeKitStream(runtime, baseProfile), /fixture_intercepted/);
  assert.ok(streamArgs.includes('discardcorrupt'));
  assert.ok(!streamArgs.some((arg) => arg.includes('nobuffer')));
  assert.ok(streamArgs.includes('-fpsprobesize'));
  assert.ok(streamArgs.includes('low_delay'));
  assert.ok(streamArgs.includes('superfast'));
  assert.ok(streamArgs.includes('1500k'));
  assert.ok(streamArgs.includes('repeat-headers=1:bframes=0'));
  assert.ok(streamArgs.includes('131072'));
  assert.ok(streamArgs.includes('50000'));
  assert.ok(streamArgs.includes('aresample=async=1:first_pts=0,volume=1'));
  assert.ok(streamArgs.includes('-flush_packets'));

  assert.throws(
    () => spawnHomeKitStream(runtime, { ...baseProfile, videoCodec: 'copy' }),
    /fixture_intercepted/,
  );
  assert.ok(copyArgs.includes('+genpts+discardcorrupt'));
  assert.ok(copyArgs.includes('copy'));
  assert.ok(copyArgs.includes('dump_extra=freq=keyframe'));
  assert.ok(copyArgs.includes('32768'));
  assert.ok(copyArgs.includes('0'));

  assert.throws(
    () => spawnHomeKitSnapshot(runtime, 'rtsp://127.0.0.1:41234/session-1'),
    /fixture_intercepted/,
  );
  assert.ok(snapArgs.includes('discardcorrupt'));
  assert.ok(snapArgs.includes('-fpsprobesize'));
  assert.ok(snapArgs.includes('50000'));

  assert.throws(() => spawnHomeKitTalkback(runtime, 'v=0\r\n', 1), /fixture_intercepted/);
  assert.ok(talkArgs.includes('pipe,udp,rtp,srtp,crypto'));
  assert.ok(talkArgs.includes('nobuffer'));
  assert.ok(talkArgs.includes('low_delay'));
  assert.ok(talkArgs.includes('200000'));
  assert.ok(talkArgs.includes('-flush_packets'));

  const mockRtsp = async (rtpmap: string) => {
    const server = net.createServer((socket) => {
      socket.once('data', () => {
        const sdp = `v=0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 ${rtpmap}\r\n`;
        socket.end(
          `RTSP/1.0 200 OK\r\nCSeq: 1\r\nContent-Type: application/sdp\r\nContent-Length: ${Buffer.byteLength(sdp)}\r\n\r\n${sdp}`,
        );
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    onTestFinished(() => {
      server.close();
    });
    return `rtsp://127.0.0.1:${port}/${randomUUID()}`;
  };

  assert.equal(await probeLoopbackH264(await mockRtsp('H264/90000')), true);
  assert.equal(await probeLoopbackH264(await mockRtsp('H265/90000')), false);
  assert.equal(await probeLoopbackH264('rtsp://192.168.1.50:554/stream1'), false);
});

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeCameraMedia } from '../../src/stream/native.js';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { binary, nativeWorker } from '../support/native/worker.js';
import { freeTcpPort, freeUdpPort } from '../support/native/ports.js';
import { required } from '../support/values.js';
import { cleanup, stopProcess } from '../support/process.js';

const bindLoopbackUdp = async () => {
  const socket = dgram.createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  return socket;
};

test(
  'native C++ HomeKit SRTP streams mid-GOP H.264 + Opus + SRTCP with zero IDR stall and decrypts via FFmpeg',
  { skip: !binary, timeout: 60000 },
  async (t) => {
    const source = nativeWorker();
    const directory = await mkdtemp(join(tmpdir(), 'haus-native-hk-srtp-'));
    const runtime = new MediaRuntime();
    let generator: ChildProcess | undefined;
    let decoder: ChildProcess | undefined;
    let videoTap: dgram.Socket | undefined;
    let audioTap: dgram.Socket | undefined;
    const engine = new NativeCameraMedia(directory, { binary, runtime });

    t.onTestFinished(() =>
      cleanup(
        () => {
          videoTap?.close();
          audioTap?.close();
        },
        () => stopProcess(decoder),
        () => engine.stop(),
        () => stopProcess(generator),
        () => source.close(),
        () => rm(directory, { recursive: true, force: true }),
      ),
    );

    await source.waitFor('ready');
    const sourceId = randomUUID();
    const sourcePort = await freeTcpPort();
    const sourceVideoPort = await freeUdpPort();
    const sourceAudioPort = await freeUdpPort();
    source.send({
      cmd: 'start_relay',
      did: sourceId,
      rtsp_port: sourcePort,
      rtp_port: sourceVideoPort,
      audio_rtp_port: sourceAudioPort,
      rtsp_path: sourceId,
    });
    assert.equal((await source.waitFor('relay_started')).did, sourceId);

    // 3-second GOP (45 frames @ 15fps): proves mid-GOP attach does NOT wait 1.5–3s for next IDR.
    generator = runtime.spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-re',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=640x360:rate=15',
        '-re',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=660:sample_rate=16000',
        '-map',
        '0:v:0',
        '-an',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-tune',
        'zerolatency',
        '-pix_fmt',
        'yuv420p',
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
        `rtp://127.0.0.1:${sourceVideoPort}?pkt_size=1200`,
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
        `rtp://127.0.0.1:${sourceAudioPort}?pkt_size=1200`,
      ],
      { stdio: 'ignore' },
    );
    await once(generator, 'spawn');

    await engine.initialize('192.168.1.20');
    const cameraId = randomUUID();
    await engine.add(cameraId, `rtsp://127.0.0.1:${sourcePort}/${sourceId}`);
    await Promise.race([
      required(engine.sessions.get(cameraId)).readyPromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('source prewarm timeout')), 15000),
      ),
    ]);

    // Advance 1.2s into the 3-second GOP so we are deep inside the GOP (18+ P-frames past IDR).
    await new Promise((resolve) => setTimeout(resolve, 1200));

    // Phase A: Measure raw C++ SRTP + SRTCP delivery latency on loopback UDP sockets.
    videoTap = await bindLoopbackUdp();
    audioTap = await bindLoopbackUdp();
    const vKeyHex = randomBytes(30).toString('hex');
    const aKeyHex = randomBytes(30).toString('hex');
    const vSsrc = 0x11223344;
    const aSsrc = 0x55667788;

    let firstVideoRtpMs = -1;
    let firstVideoSrMs = -1;
    let firstAudioRtpMs = -1;
    let firstAudioSrMs = -1;
    let videoRtpCount = 0;
    let audioRtpCount = 0;
    const startedAt = Date.now();

    videoTap.on('message', (msg) => {
      const elapsed = Date.now() - startedAt;
      if (msg[1] === 200) {
        if (firstVideoSrMs < 0) firstVideoSrMs = elapsed;
      } else if ((msg[1]! & 0x7f) === 99) {
        if (firstVideoRtpMs < 0) firstVideoRtpMs = elapsed;
        videoRtpCount++;
      }
    });
    audioTap.on('message', (msg) => {
      const elapsed = Date.now() - startedAt;
      if (msg[1] === 200) {
        if (firstAudioSrMs < 0) firstAudioSrMs = elapsed;
      } else if ((msg[1]! & 0x7f) === 110) {
        if (firstAudioRtpMs < 0) firstAudioRtpMs = elapsed;
        audioRtpCount++;
      }
    });

    const streamA = randomUUID();
    const okA = await engine.startHomeKit({
      streamId: streamA,
      sessionId: cameraId,
      video: { port: videoTap.address().port, payloadType: 99, ssrc: vSsrc, keyHex: vKeyHex },
      audio: { port: audioTap.address().port, payloadType: 110, ssrc: aSsrc, keyHex: aKeyHex },
    });
    assert.equal(
      okA,
      true,
      'native C++ HomeKit stream should start immediately on warm H.264+Opus',
    );

    await new Promise((resolve) => setTimeout(resolve, 400));
    engine.stopHomeKit(streamA);

    assert.ok(
      firstVideoRtpMs >= 0 && firstVideoRtpMs < 200,
      `first video SRTP packet must arrive within 200ms (got ${firstVideoRtpMs}ms)`,
    );
    assert.ok(
      firstVideoSrMs >= 0 && firstVideoSrMs < 250,
      `first video SRTCP SR must arrive within 250ms (got ${firstVideoSrMs}ms)`,
    );
    assert.ok(
      firstAudioRtpMs >= 0 && firstAudioRtpMs < 250,
      `first audio SRTP packet must arrive within 250ms (got ${firstAudioRtpMs}ms)`,
    );
    assert.ok(
      firstAudioSrMs >= 0 && firstAudioSrMs < 250,
      `first audio SRTCP SR must arrive within 250ms (got ${firstAudioSrMs}ms)`,
    );
    assert.ok(
      videoRtpCount >= 10,
      `expected cached full GOP + live packets within 400ms, got ${videoRtpCount}`,
    );
    assert.ok(
      audioRtpCount >= 10,
      `expected live 20ms Opus packets within 400ms, got ${audioRtpCount}`,
    );

    // Phase B: Prove real FFmpeg decrypts and decodes our libsrtp2 video + Opus audio cleanly.
    const decVideoPort = await freeUdpPort();
    const decAudioPort = await freeUdpPort();
    const sdp = [
      'v=0',
      'o=- 0 0 IN IP4 127.0.0.1',
      's=Haus Native HomeKit Verify',
      'c=IN IP4 127.0.0.1',
      't=0 0',
      `m=video ${decVideoPort} RTP/SAVP 99`,
      'a=rtpmap:99 H264/90000',
      'a=fmtp:99 packetization-mode=1',
      `a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${Buffer.from(vKeyHex, 'hex').toString('base64')}`,
      `m=audio ${decAudioPort} RTP/SAVP 110`,
      'a=rtpmap:110 opus/48000/2',
      `a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${Buffer.from(aKeyHex, 'hex').toString('base64')}`,
      '',
    ].join('\r\n');

    decoder = runtime.spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'warning',
        '-protocol_whitelist',
        'pipe,udp,rtp,srtp,crypto',
        '-f',
        'sdp',
        '-i',
        'pipe:0',
        '-t',
        '1.2',
        '-f',
        'null',
        '-',
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );
    let decStderr = '';
    decoder.stderr?.on('data', (chunk: Buffer) => {
      decStderr += chunk.toString('utf8');
    });
    decoder.stdin?.end(sdp);
    await once(decoder, 'spawn');
    // Give FFmpeg ~120ms to bind its SDP UDP ports before firing the instant GOP burst.
    await new Promise((resolve) => setTimeout(resolve, 120));

    const streamB = randomUUID();
    const okB = await engine.startHomeKit({
      streamId: streamB,
      sessionId: cameraId,
      video: { port: decVideoPort, payloadType: 99, ssrc: vSsrc, keyHex: vKeyHex },
      audio: { port: decAudioPort, payloadType: 110, ssrc: aSsrc, keyHex: aKeyHex },
    });
    assert.equal(okB, true);

    const [exitCode] = (await once(decoder, 'close')) as [number | null];
    engine.stopHomeKit(streamB);
    assert.equal(exitCode, 0, `FFmpeg SRTP decode failed (code=${exitCode}): ${decStderr}`);
    assert.doesNotMatch(decStderr, /authentication|decrypt|SRTP/i);
  },
);

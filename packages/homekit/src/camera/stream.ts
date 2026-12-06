/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ChildProcess } from 'node:child_process';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import type { MediaRuntime } from '@haus/media/pipeline';
import {
  normalizeHomeKitVideo,
  spawnHomeKitStream,
  spawnHomeKitTalkback,
  type HomeKitInputProfile,
} from '@haus/media/stream';
import type {
  HomeKitNativeLive,
  MediaContext,
  MediaSession,
  Prepare,
  PrepareReply,
  Start,
  Video,
} from '../contracts.js';
import {
  stopNativeHomeKitSession,
  tryStartNativeHomeKitStream,
  tuneHomeKitSocketBuffers,
} from './native.js';
import {
  bindHomeKitRtpPort,
  generateSsrc,
  lanTargetIp,
  normalizeIp,
  redactHomeKitError,
} from './net.js';
export { snapshotHomeKitStream } from './snapshot.js';
import { attachStderr, isMissingAudioError, waitForProcessSpawn } from './process.js';
import { probeLoopbackH264 } from './rtsp-probe.js';

const integer = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;
const port = (n: unknown): n is number => integer(n, 1, 65535);
const uuid = (n: unknown): n is string => typeof n === 'string' && /^[a-f0-9-]{36}$/.test(n);

export interface StreamHost {
  runtime: MediaRuntime;
  nativeLive?: HomeKitNativeLive;
  inputProfile?: HomeKitInputProfile;
  rtpPortRange: [number, number];
  now: () => number;
  streams: Map<string, MediaSession>;
  context(value: MediaContext): Promise<string>;
  child(create: () => ChildProcess, admitted?: boolean): ChildProcess;
  kill(child: ChildProcess | undefined): void;
  terminate(child: ChildProcess | undefined): Promise<void>;
  stopStream(sessionId: string): void;
}

export function bindHomeKitRtp(host: StreamHost, protocol: 'udp4' | 'udp6') {
  return bindHomeKitRtpPort(host.rtpPortRange, protocol);
}

export async function prepareHomeKitStream(
  host: StreamHost,
  value: Prepare,
): Promise<PrepareReply> {
  const request = value.request;
  if (!uuid(request?.sessionID) || !lanTargetIp(request.targetAddress) || host.streams.size >= 8)
    throw Error('invalid_homekit_session');
  for (const kind of ['audio', 'video'] as const) {
    const media = request[kind];
    if (
      !port(media?.port) ||
      media.srtpCryptoSuite !== 0 ||
      !/^[a-f0-9]{32}$/.test(media.key) ||
      !/^[a-f0-9]{28}$/.test(media.salt)
    )
      throw Error('invalid_homekit_crypto');
  }
  await host.context(value);
  if (host.streams.has(request.sessionID)) throw Error('homekit_session_busy');
  const session: MediaSession = {
    context: value,
    request,
    until: host.now() + 30000,
    ssrc: { audio: 0, video: 0 },
    sockets: {},
    senders: {},
    forward: false,
    children: new Set(),
  };
  host.streams.set(request.sessionID, session);
  const peerTarget = normalizeIp(request.targetAddress);
  try {
    for (const kind of ['video', 'audio'] as const) {
      const socket = await bindHomeKitRtp(
        host,
        request.targetAddress.includes(':') ? 'udp6' : 'udp4',
      );
      session.sockets[kind] = socket;
      session.ssrc[kind] = generateSsrc();
      const sender = dgram.createSocket('udp4');
      session.senders[kind] = sender;
      sender.on('error', () => host.stopStream(request.sessionID));
      sender.on('message', (packet) => {
        if (kind === 'video') session.onVideoPacket?.(packet);
        socket.send(packet, request[kind].port, request.targetAddress, () => {});
      });
      sender.bind(0, '127.0.0.1');
      await once(sender, 'listening');
      tuneHomeKitSocketBuffers(socket, sender);
      socket.on('error', () => host.stopStream(request.sessionID));
      socket.on('message', (bytes, remote) => {
        if (normalizeIp(remote.address) !== peerTarget) return;
        session.until = host.now() + 45000;
        if (kind === 'audio' && session.forward && bytes.length <= 4096) {
          handleIncomingTalkPacket(host, session, sender, bytes);
        }
      });
    }
    return {
      addressOverride: value.address,
      video: { port: session.sockets.video!.address().port, ssrc: session.ssrc.video },
      audio: { port: session.sockets.audio!.address().port, ssrc: session.ssrc.audio },
    };
  } catch (error) {
    host.stopStream(request.sessionID);
    throw error;
  }
}

async function launchStream(
  host: StreamHost,
  session: MediaSession,
  input: string,
  video: Video,
  value: Start,
  audioSource: 'input' | 'silence',
  videoCodec: 'copy' | 'libx264' = 'libx264',
): Promise<void> {
  const v = value.request.video;
  const a = value.request.audio;
  const child = host.child(() =>
    spawnHomeKitStream(host.runtime, {
      source: input,
      input: host.inputProfile,
      video,
      videoCodec,
      videoOutput: {
        payloadType: v.pt,
        ssrc: session.ssrc.video,
        key: session.request.video.key,
        salt: session.request.video.salt,
        port: session.senders.video!.address().port,
        packetSize: v.mtu,
      },
      audioOutput: {
        payloadType: a.pt,
        ssrc: session.ssrc.audio,
        key: session.request.audio.key,
        salt: session.request.audio.salt,
        port: session.senders.audio!.address().port,
        packetSize: 400,
      },
      audio: {
        codec: 'opus',
        sampleRate: a.sample_rate * 1000,
        bitrate: a.max_bit_rate,
        packetTime: a.packet_time,
      },
      audioSource,
      microphoneVolume: value.microphoneMuted
        ? 0
        : Math.max(0, Math.min(1, (value.microphoneVolume ?? 100) / 100)),
    }),
  );
  const stderr = attachStderr(child);
  child.stdout?.resume();
  session.children.add(child);
  session.started = true;
  session.until = host.now() + 45000;
  try {
    await waitForProcessSpawn(child, 5000);
  } catch (error) {
    session.children.delete(child);
    host.kill(child);
    const details = stderr();
    if (details)
      console.warn(
        `[homekit-media] live stream (${audioSource}) failed:`,
        redactHomeKitError(details),
      );
    throw error;
  }
  let gotVideo = false;
  let timedOut = false;
  const onVideoPacket = (packet: Buffer) => {
    const byte = packet[1];
    if (byte === undefined || (byte >= 192 && byte <= 223)) return;
    if ((byte & 127) !== v.pt) return;
    gotVideo = true;
    clearTimeout(watchdog);
    if (session.onVideoPacket === onVideoPacket) session.onVideoPacket = undefined;
  };
  session.onVideoPacket = onVideoPacket;
  const watchdog = setTimeout(() => {
    if (gotVideo || !session.children.has(child)) return;
    timedOut = true;
    if (session.onVideoPacket === onVideoPacket) session.onVideoPacket = undefined;
    const details = stderr();
    console.warn(
      `[homekit-media] live stream (${audioSource}) timed out waiting for first video packet`,
      details ? redactHomeKitError(details) : '',
    );
    host.stopStream(value.request.sessionID);
  }, 12000);
  watchdog.unref();
  child.once('close', () => {
    clearTimeout(watchdog);
    if (session.onVideoPacket === onVideoPacket) session.onVideoPacket = undefined;
    if (!session.children.has(child)) return;
    session.children.delete(child);
    const details = stderr();
    if (!gotVideo && !timedOut && host.streams.get(value.request.sessionID) === session) {
      if (audioSource === 'input' && isMissingAudioError(details)) {
        void launchStream(host, session, input, video, value, 'silence', videoCodec).catch(() => {
          host.stopStream(value.request.sessionID);
        });
        return;
      }
      if (videoCodec === 'copy') {
        void launchStream(host, session, input, video, value, audioSource, 'libx264').catch(() => {
          host.stopStream(value.request.sessionID);
        });
        return;
      }
      if (audioSource === 'input') {
        void launchStream(host, session, input, video, value, 'silence', 'libx264').catch(() => {
          host.stopStream(value.request.sessionID);
        });
        return;
      }
    }
    if (details && !timedOut)
      console.warn(
        `[homekit-media] live stream (${audioSource}) exited:`,
        redactHomeKitError(details),
      );
    host.stopStream(value.request.sessionID);
  });
}

const TALK_IDLE_MS = 2500;
const TALK_PENDING_LIMIT = 32;

function isRtpPayload(bytes: Buffer, payloadType: number): boolean {
  if (bytes.length < 12) return false;
  const second = bytes[1]!;
  // Exclude RTCP packets (payload types 200..204, high bit set or clear in 192..223).
  if (second >= 192 && second <= 223) return false;
  return (second & 127) === payloadType;
}

function finishTalkBurst(host: StreamHost, session: MediaSession): void {
  clearTimeout(session.talkIdleTimer);
  session.talkIdleTimer = undefined;
  const oldTalk = session.talk;
  const oldChild = session.talkChild;
  session.talkChild = undefined;
  session.talkPort = undefined;
  session.talkPending = undefined;
  if (session.forward) {
    session.talk = new PassThrough({ highWaterMark: 128 * 1024 });
    session.talk.on('error', () => {});
    session.talkClaimed = false;
  }
  if (oldChild) {
    if (oldTalk) oldChild.stdout?.unpipe(oldTalk);
    host.kill(oldChild);
  }
  oldTalk?.end();
}

function armTalkIdleTimer(host: StreamHost, session: MediaSession): void {
  clearTimeout(session.talkIdleTimer);
  session.talkIdleTimer = setTimeout(() => finishTalkBurst(host, session), TALK_IDLE_MS);
  session.talkIdleTimer.unref();
}

function ensureTalkProcess(host: StreamHost, session: MediaSession, sender: dgram.Socket): void {
  if (session.talkStarting || session.talkChild || !session.forward || !session.talkAudio) return;
  const audio = session.talkAudio;
  const volume = session.talkVolume ?? 100;
  const activeTalk = session.talk;
  if (!activeTalk) return;
  session.talkStarting = (async () => {
    const reservation = dgram.createSocket('udp4');
    reservation.bind(0, '127.0.0.1');
    await once(reservation, 'listening');
    const talkPort = reservation.address().port;
    reservation.close();
    if (!session.forward || session.talk !== activeTalk) return;
    const key = Buffer.from(session.request.audio.key + session.request.audio.salt, 'hex').toString(
      'base64',
    );
    const sdp = `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=Haus HomeKit Talkback\r\nc=IN IP4 127.0.0.1\r\nt=0 0\r\nm=audio ${talkPort} RTP/SAVP ${audio.pt}\r\na=rtpmap:${audio.pt} opus/48000/2\r\na=fmtp:${audio.pt} minptime=10;useinbandfec=1\r\na=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${key}\r\n`;
    const child = host.child(
      () => spawnHomeKitTalkback(host.runtime, sdp, Math.max(0, Math.min(1, volume / 100))),
      false,
    );
    const stderr = attachStderr(child);
    session.children.add(child);
    session.talkChild = child;
    session.talkPort = talkPort;
    child.stdout!.pipe(activeTalk, { end: false });
    child.stdin!.on('error', () => {});
    child.stdin!.end(sdp);
    child.once('close', () => {
      session.children.delete(child);
      if (session.talkChild !== child) return;
      const details = stderr();
      if (details && !/Connection timed out/i.test(details)) {
        console.warn('[homekit-media] talkback decoder exited:', redactHomeKitError(details));
      }
      finishTalkBurst(host, session);
    });
    const queued = session.talkPending ?? [];
    session.talkPending = undefined;
    if (queued.length) {
      setTimeout(() => {
        if (session.talkPort !== talkPort || !session.forward) return;
        for (const packet of queued) sender.send(packet, talkPort, '127.0.0.1', () => {});
      }, 35).unref();
    }
  })()
    .catch((error) => {
      console.warn('[homekit-media] talkback start failed:', redactHomeKitError(error));
      session.talkPending = undefined;
    })
    .finally(() => {
      session.talkStarting = undefined;
    });
}

function handleIncomingTalkPacket(
  host: StreamHost,
  session: MediaSession,
  sender: dgram.Socket,
  bytes: Buffer,
): void {
  if (!session.talkAudio || !isRtpPayload(bytes, session.talkAudio.pt)) return;
  armTalkIdleTimer(host, session);
  if (session.talkPort) {
    sender.send(bytes, session.talkPort, '127.0.0.1', () => {});
    return;
  }
  session.talkPending ??= [];
  if (session.talkPending.length < TALK_PENDING_LIMIT) {
    session.talkPending.push(Buffer.from(bytes));
  }
  ensureTalkProcess(host, session, sender);
}

export async function startHomeKitTalk(
  _host: StreamHost,
  session: MediaSession,
  audio: Start['request']['audio'],
  volume = 100,
): Promise<void> {
  clearTimeout(session.talkIdleTimer);
  session.talkIdleTimer = undefined;
  session.talkChild = undefined;
  session.talkPort = undefined;
  session.talkPending = undefined;
  session.talkAudio = audio;
  session.talkVolume = volume;
  session.talk = new PassThrough({ highWaterMark: 128 * 1024 });
  session.talk.on('error', () => {});
  session.talkClaimed = false;
  session.forward = true;
}

/** Release a claimed talk stream back to ready state when the consumer disconnects mid-session. */
export function releaseHomeKitTalk(
  host: StreamHost,
  session: MediaSession,
  claimed: PassThrough,
): void {
  if (!session.forward || session.talk !== claimed) return;
  if (session.talkChild) {
    finishTalkBurst(host, session);
    return;
  }
  const fresh = new PassThrough({ highWaterMark: 128 * 1024 });
  fresh.on('error', () => {});
  session.talk = fresh;
  session.talkClaimed = false;
  claimed.destroy();
}

export async function startHomeKitStream(host: StreamHost, value: Start) {
  const session = host.streams.get(value.request?.sessionID);
  if (!session || session.context.owner !== value.owner) throw Error('invalid_homekit_session');
  const v = value.request.video;
  const a = value.request.audio;
  const video = normalizeHomeKitVideo({ ...v, bitrate: v.max_bit_rate });
  if (
    !integer(v.pt, 96, 127) ||
    !integer(v.mtu, 188, 1500) ||
    a?.codec !== 'OPUS' ||
    ![16, 24].includes(a.sample_rate) ||
    !integer(a.pt, 96, 127) ||
    !integer(a.max_bit_rate, 8, 128) ||
    ![20, 40, 60].includes(a.packet_time)
  )
    throw Error('invalid_homekit_stream');
  const input = await host.context(session.context);
  stopNativeHomeKitSession(host.nativeLive, session, value.request.sessionID);
  const previous = [...session.children];
  session.children.clear();
  session.forward = false;
  clearTimeout(session.talkIdleTimer);
  session.talkIdleTimer = undefined;
  session.talkChild = undefined;
  session.talkPort = undefined;
  session.talkPending = undefined;
  session.talkAudio = undefined;
  session.talk?.destroy();
  session.talk = undefined;
  session.talkClaimed = false;
  await Promise.all(previous.map((child) => host.terminate(child)));
  if (host.streams.get(value.request.sessionID) !== session) throw Error('invalid_homekit_session');
  const nativeStarted = await tryStartNativeHomeKitStream(
    host.nativeLive,
    session,
    value,
    video,
    host.now,
  );
  if (!nativeStarted) {
    const videoCodec = video.width >= 1280 && (await probeLoopbackH264(input)) ? 'copy' : 'libx264';
    await launchStream(host, session, input, video, value, 'input', videoCodec);
  }
  if (value.talkback) {
    try {
      await startHomeKitTalk(host, session, a, value.speakerVolume);
    } catch (error) {
      console.warn('[homekit-media] talkback disabled:', redactHomeKitError(error));
    }
  }
  return { started: true, native: nativeStarted };
}

export function stopHomeKitStream(host: StreamHost, sessionId: string): void {
  const session = host.streams.get(sessionId);
  host.streams.delete(sessionId);
  if (!session) return;
  stopNativeHomeKitSession(host.nativeLive, session, sessionId);
  session.forward = false;
  session.onVideoPacket = undefined;
  clearTimeout(session.talkIdleTimer);
  session.talkIdleTimer = undefined;
  session.talkChild = undefined;
  session.talkPort = undefined;
  session.talkPending = undefined;
  for (const child of session.children) host.kill(child);
  for (const socket of Object.values(session.sockets)) {
    try {
      socket.close();
    } catch {}
  }
  for (const socket of Object.values(session.senders)) {
    try {
      socket.close();
    } catch {}
  }
  session.talk?.destroy();
}

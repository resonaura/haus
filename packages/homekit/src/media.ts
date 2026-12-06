/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type {
  MediaOptions,
  MediaContext,
  MediaCommand,
  Video,
  Configure,
  Packet,
  Prepare,
  Start,
  Recorder,
  MediaSession,
  PrepareReply,
} from './contracts.js';
import { privateIp } from '@haus/media/camera';
import { defaultMediaRuntime, MediaRuntime } from '@haus/media/pipeline';
import { normalizeHomeKitVideo } from '@haus/media/stream';
import type { MediaRuntime as MediaRuntimeType } from '@haus/media/pipeline';
import {
  configureHomeKitRecorder,
  readHomeKitPacket,
  removeHomeKitRecorder,
} from './camera/recorder.js';
import {
  bindHomeKitRtp,
  prepareHomeKitStream,
  releaseHomeKitTalk,
  snapshotHomeKitStream,
  startHomeKitStream,
  startHomeKitTalk,
  stopHomeKitStream,
} from './camera/stream.js';

const id = (n: unknown): n is string => typeof n === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(n);
const uuid = (n: unknown): n is string => typeof n === 'string' && /^[a-f0-9-]{36}$/.test(n);

export function homekitVideo(value: Video) {
  return normalizeHomeKitVideo(value);
}

/** Bounded HomeKit encoders use a leased existing source. They never open a camera themselves. */
export class HomeKitMedia {
  declare input: MediaOptions['input'];
  declare nativeLive: MediaOptions['nativeLive'];
  declare capacity: MediaOptions['capacity'];
  declare maxEncoders: number;
  declare runtime: MediaRuntimeType;
  declare now: () => number;
  declare inputProfile: MediaOptions['inputProfile'];
  declare rtpPortRange: [number, number];
  recorders = new Map<string, Recorder>();
  streams = new Map<string, MediaSession>();
  children = new Set<ChildProcess>();
  encoders = new Set<ChildProcess>();
  generations = new Map<string, { generation: number; at: number }>();
  timer: NodeJS.Timeout;
  stopped = false;

  constructor({
    input,
    nativeLive,
    capacity,
    maxEncoders = 2,
    spawnProcess,
    runtime = defaultMediaRuntime,
    now = Date.now,
    inputProfile,
    rtpPortRange = [8600, 8631],
  }: MediaOptions) {
    Object.assign(this, {
      input,
      nativeLive,
      capacity,
      maxEncoders,
      runtime: spawnProcess ? new MediaRuntime({ tools: runtime.tools, spawnProcess }) : runtime,
      now,
      inputProfile,
      rtpPortRange,
    });
    this.timer = setInterval(() => this.sweep(), 1000);
    this.timer.unref();
  }

  status() {
    return {
      profile: 1,
      active: this.children.size,
      max: this.maxEncoders,
      pressured: this.capacity?.pressured === true,
    };
  }

  child(create: () => ChildProcess, admitted = true): ChildProcess {
    if (
      this.stopped ||
      this.children.size >= this.maxEncoders * 2 + 4 ||
      (admitted && (this.capacity?.pressured || this.encoders.size >= this.maxEncoders))
    )
      throw Error('homekit_capacity_busy');
    const child = create();
    this.children.add(child);
    if (admitted) this.encoders.add(child);
    child.once('close', () => {
      this.children.delete(child);
      this.encoders.delete(child);
    });
    child.on('error', () => {});
    return child;
  }

  kill(child: ChildProcess | undefined) {
    if (!child || child.exitCode !== null || child.killed) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    }, 1500);
    timer.unref();
  }

  async terminate(child: ChildProcess | undefined) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const ended = once(child, 'close').catch(() => {});
    this.kill(child);
    await ended;
  }

  context(value: MediaContext) {
    if (
      !value ||
      !/^camera\.[a-z0-9_]{1,120}$/.test(value.cameraId) ||
      !id(value.owner) ||
      !uuid(value.sessionId) ||
      !privateIp(value.address)
    )
      throw Error('invalid_homekit_context');
    return this.input(value);
  }

  configure(value: Configure) {
    return configureHomeKitRecorder(this, value);
  }

  removeRecorder(owner: string) {
    return removeHomeKitRecorder(this, owner);
  }

  packet(value: Packet, signal?: AbortSignal) {
    return readHomeKitPacket(this, value, signal);
  }

  bindRtp(protocol: 'udp4' | 'udp6') {
    return bindHomeKitRtp(this, protocol);
  }

  prepare(value: Prepare): Promise<PrepareReply> {
    return prepareHomeKitStream(this, value);
  }

  start(value: Start) {
    return startHomeKitStream(this, value);
  }

  startTalk(session: MediaSession, audio: Start['request']['audio'], volume = 100) {
    return startHomeKitTalk(this, session, audio, volume);
  }

  stopStream(sessionId: string) {
    stopHomeKitStream(this, sessionId);
  }

  snapshot(value: MediaContext) {
    return snapshotHomeKitStream(this, value);
  }

  async command(value: MediaCommand, signal?: AbortSignal) {
    if (!value || !id(value.owner)) throw Error('invalid_homekit_context');
    if (value.action === 'configure') return this.configure(value);
    if (value.action === 'open' || value.action === 'next' || value.action === 'close')
      return this.packet(value, signal);
    if (value.action === 'prepare') return this.prepare(value);
    if (value.action === 'start') return this.start(value);
    if (value.action === 'stop') {
      const session = this.streams.get(value.sessionID);
      if (session?.context.owner === value.owner) this.stopStream(value.sessionID);
      return { stopped: true };
    }
    if (value.action === 'snapshot') return this.snapshot(value);
    if (value.action === 'talk') {
      const session = this.streams.get(value.sessionID);
      if (!session?.talk || session.context.owner !== value.owner || session.talkClaimed)
        throw Error('homekit_talk_unavailable');
      const claimed = session.talk;
      session.talkClaimed = true;
      const release = () => {
        claimed.off('close', release);
        signal?.removeEventListener('abort', release);
        if (this.streams.get(value.sessionID) === session)
          releaseHomeKitTalk(this, session, claimed);
      };
      claimed.once('close', release);
      signal?.addEventListener('abort', release, { once: true });
      return { stream: claimed, mime: 'audio/webm' };
    }
    if (value.action === 'lease') {
      await this.context(value);
      const recorder = this.recorders.get(value.owner);
      if (recorder) recorder.until = this.now() + 60000;
      const session = value.sessionID ? this.streams.get(value.sessionID) : undefined;
      if (session?.context.owner === value.owner) session.until = this.now() + 45000;
      return { renewed: true };
    }
    throw Error('invalid_homekit_action');
  }

  sweep() {
    for (const [owner, recorder] of this.recorders) {
      if (recorder.until <= this.now()) this.removeRecorder(owner);
      for (const [reader, until] of recorder.readers)
        if (until <= this.now()) recorder.readers.delete(reader);
    }
    for (const [sessionId, session] of this.streams)
      if (session.until <= this.now()) this.stopStream(sessionId);
    for (const [owner, update] of this.generations)
      if (!this.recorders.has(owner) && update.at < this.now() - 120000)
        this.generations.delete(owner);
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    for (const sessionId of this.streams.keys()) this.stopStream(sessionId);
    for (const owner of this.recorders.keys()) this.removeRecorder(owner);
    const children = [...this.children];
    for (const child of children) this.kill(child);
    await Promise.allSettled(children.map((child) => once(child, 'close')));
  }
}

export { mediaCommand } from './wire.js';

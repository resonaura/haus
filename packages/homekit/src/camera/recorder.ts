/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { MediaRuntime } from '@haus/media/pipeline';
import {
  normalizeHomeKitVideo,
  spawnHomeKitRecorder,
  type HomeKitInputProfile,
} from '@haus/media/stream';
import type { Configure, MediaContext, Packet, Recorder, Video } from '../contracts.js';
import { HomeKitFragments } from '../fragments.js';
import { redactHomeKitError } from './net.js';
import { attachStderr, isMissingAudioError } from './process.js';

const integer = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;
const ownerId = (n: unknown): n is string =>
  typeof n === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(n);
const rates = [8000, 16000, 24000, 32000, 44100, 48000];

export interface RecorderHost {
  runtime: MediaRuntime;
  inputProfile?: HomeKitInputProfile;
  now: () => number;
  stopped: boolean;
  recorders: Map<string, Recorder>;
  generations: Map<string, { generation: number; at: number }>;
  context(value: MediaContext): Promise<string>;
  child(create: () => ChildProcess, admitted?: boolean): ChildProcess;
  kill(child: ChildProcess | undefined): void;
  terminate(child: ChildProcess | undefined): Promise<void>;
}

function waitForRecorder(
  recorder: Recorder,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      recorder.waiters.delete(done);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    recorder.waiters.add(done);
    if (signal?.aborted) done();
    else signal?.addEventListener('abort', done, { once: true });
  });
}

function spawnRecorderProcess(
  host: RecorderHost,
  owner: string,
  recorder: Recorder,
  input: string,
  video: Video,
  withAudio: boolean,
): void {
  const { configuration } = recorder;
  const child = host.child(() =>
    spawnHomeKitRecorder(host.runtime, {
      source: input,
      input: host.inputProfile,
      video,
      fragmentLength: configuration.fragmentLength,
      audio: withAudio
        ? { sampleRate: configuration.audioRate, bitrate: configuration.audioBitrate }
        : undefined,
    }),
  );
  recorder.child = child;
  const stderr = attachStderr(child);
  const parser = new HomeKitFragments((data, initialization) => {
    if (recorder.child !== child) return;
    if (initialization) recorder.initialization = data;
    else {
      recorder.fragments.push({ sequence: ++recorder.sequence, at: host.now(), data });
      recorder.bytes += data.length;
      const keep = configuration.prebufferLength + configuration.fragmentLength * 3;
      while (
        recorder.fragments.length > 1 &&
        (recorder.bytes > 12 * 1024 ** 2 || recorder.fragments[1].at < host.now() - keep)
      )
        recorder.bytes -= recorder.fragments.shift()!.data.length;
    }
    for (const done of recorder.waiters) done();
  });
  child.stdout!.on('data', (chunk: Buffer) => {
    try {
      parser.push(chunk);
    } catch {
      recorder.failed = true;
      host.kill(child);
    }
  });
  const failed = () => {
    if (recorder.child !== child) return;
    const details = stderr();
    if (
      withAudio &&
      !recorder.initialization &&
      !recorder.failed &&
      !host.stopped &&
      host.recorders.get(owner) === recorder &&
      isMissingAudioError(details)
    ) {
      try {
        spawnRecorderProcess(host, owner, recorder, input, video, false);
        return;
      } catch {
        /* Fall through to mark recorder failed. */
      }
    }
    if (details && !recorder.failed)
      console.warn('[homekit-media] HKSV recorder exited:', redactHomeKitError(details));
    recorder.failed = true;
    for (const done of recorder.waiters) done();
  };
  child.once('error', failed);
  child.once('close', failed);
}

export function removeHomeKitRecorder(host: RecorderHost, owner: string): ChildProcess | undefined {
  const recorder = host.recorders.get(owner);
  host.recorders.delete(owner);
  if (!recorder) return undefined;
  recorder.failed = true;
  host.kill(recorder.child);
  for (const done of recorder.waiters) done();
  return recorder.child;
}

export async function configureHomeKitRecorder(host: RecorderHost, value: Configure) {
  if (!ownerId(value?.owner) || !Number.isSafeInteger(value.generation) || value.generation < 0)
    throw Error('invalid_homekit_context');
  const prior = host.generations.get(value.owner);
  if (prior && value.generation < prior.generation) throw Error('homekit_configuration_superseded');
  // A privacy stop wins even if a slower, older configure request completes later.
  const update = { generation: value.generation, at: host.now() };
  host.generations.set(value.owner, update);
  if (value.configuration === null) {
    await host.terminate(removeHomeKitRecorder(host, value.owner));
    return { active: false };
  }
  const configuration = value.configuration;
  const video = normalizeHomeKitVideo(configuration?.video);
  const audioBitrate =
    typeof configuration?.audioBitrate === 'number' && Number.isFinite(configuration.audioBitrate)
      ? Math.round(
          configuration.audioBitrate > 1000
            ? configuration.audioBitrate / 1000
            : configuration.audioBitrate,
        )
      : NaN;
  if (
    !integer(configuration?.fragmentLength, 1000, 4000) ||
    !integer(configuration?.prebufferLength, 1000, 16000) ||
    !rates.includes(configuration.audioRate) ||
    !integer(audioBitrate, 16, 128) ||
    typeof configuration.audio !== 'boolean'
  )
    throw Error('invalid_homekit_recording');
  const normalizedConfig = { ...configuration, audioBitrate };
  const input = await host.context(value);
  if (host.generations.get(value.owner) !== update || host.stopped)
    throw Error('homekit_configuration_superseded');
  const old = host.recorders.get(value.owner);
  const fingerprint = JSON.stringify([value.sessionId, normalizedConfig]);
  if (old?.fingerprint === fingerprint && !old.failed) {
    old.until = host.now() + 60000;
    return { active: true, ready: !!old.initialization };
  }
  await host.terminate(removeHomeKitRecorder(host, value.owner));
  if (host.generations.get(value.owner) !== update || host.stopped)
    throw Error('homekit_configuration_superseded');
  const recorder: Recorder = {
    child: undefined!,
    fingerprint,
    configuration: normalizedConfig,
    fragments: [],
    bytes: 0,
    sequence: 0,
    until: host.now() + 60000,
    readers: new Map(),
    waiters: new Set(),
  };
  host.recorders.set(value.owner, recorder);
  try {
    spawnRecorderProcess(host, value.owner, recorder, input, video, normalizedConfig.audio);
  } catch (error) {
    host.recorders.delete(value.owner);
    throw error;
  }
  return { active: true, ready: false };
}

export async function readHomeKitPacket(host: RecorderHost, value: Packet, signal?: AbortSignal) {
  const recorder = host.recorders.get(value.owner);
  if (!recorder || recorder.failed) throw Error('homekit_recording_unavailable');
  recorder.until = Math.max(recorder.until, host.now() + 60000);
  if (value.action === 'open') {
    const deadline = host.now() + 4500;
    while (
      (!recorder.initialization || !recorder.fragments.length) &&
      !recorder.failed &&
      !signal?.aborted &&
      host.now() < deadline
    ) {
      await waitForRecorder(recorder, Math.max(50, deadline - host.now()), signal);
    }
    if (recorder.failed) throw Error('homekit_recording_unavailable');
    if (!recorder.initialization || !recorder.fragments.length)
      throw Error('homekit_prebuffer_warming');
    if (recorder.readers.size) throw Error('homekit_recording_busy');
    const readerId = randomUUID();
    const after = host.now() - recorder.configuration.prebufferLength;
    const first = recorder.fragments.find((part) => part.at >= after) ?? recorder.fragments.at(-1);
    recorder.readers.set(readerId, host.now() + 30000);
    return {
      readerId,
      cursor: first!.sequence - 1,
      data: recorder.initialization.toString('base64'),
    };
  }
  if (typeof value.readerId !== 'string' || !recorder.readers.has(value.readerId))
    throw Error('invalid_homekit_reader');
  if (value.action === 'close') {
    recorder.readers.delete(value.readerId);
    return { closed: true };
  }
  if (typeof value.cursor !== 'number' || !Number.isSafeInteger(value.cursor) || value.cursor < 0)
    throw Error('invalid_homekit_cursor');
  recorder.readers.set(value.readerId, host.now() + 30000);
  const cursor = value.cursor;
  if (cursor >= recorder.sequence) await waitForRecorder(recorder, 5000, signal);
  if (recorder.failed) throw Error('homekit_recording_unavailable');
  const part = recorder.fragments.find((item) => item.sequence > cursor);
  if (part && part.sequence !== cursor + 1) throw Error('homekit_recording_overrun');
  return part
    ? { cursor: part.sequence, data: part.data.toString('base64') }
    : { cursor: value.cursor };
}

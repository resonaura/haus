/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type * as Hap from '@homebridge/hap-nodejs';
import { PassThrough, type Readable } from 'node:stream';
import type { BridgeOptions, Entry, Live, Route } from '../contracts.js';
import { redactHomeKitError } from './net.js';

export interface TalkbackBridgeHost {
  registry: BridgeOptions['registry'];
  talkback: BridgeOptions['talkback'];
  binary(
    route: Route,
    input: { action: 'talk' | 'snapshot'; sessionID?: string },
    signal?: AbortSignal,
  ): Promise<{ buffer?: Buffer; stream?: Readable }>;
}

const failure = () => Error('HomeKit media is unavailable. Check the camera worker in Haus.');

/**
 * Dynamically add HAP Service.Speaker when a camera's talkback becomes available after initial
 * accessory creation (e.g. after Eufy App connects or external talkback is configured).
 */
export function syncCameraTalkback(entry: Entry, hap: typeof Hap, available: boolean): void {
  entry.talkAvailable = available;
  if (!available) return;
  if (entry.accessory.getService(hap.Service.Speaker)) return;
  const controller = entry.controller as unknown as {
    speakerService?: Hap.Service;
    speakerMuted: boolean;
    speakerVolume: number;
    emitSpeakerChange?: () => void;
  };
  const speaker = new hap.Service.Speaker('', '');
  speaker.setCharacteristic(hap.Characteristic.Mute, Boolean(controller.speakerMuted));
  speaker.setCharacteristic(hap.Characteristic.Volume, controller.speakerVolume ?? 100);
  speaker
    .getCharacteristic(hap.Characteristic.Mute)
    .on('get', (callback) => callback(undefined, Boolean(controller.speakerMuted)))
    .on('set', (value, callback) => {
      controller.speakerMuted = Boolean(value);
      callback();
      controller.emitSpeakerChange?.();
    });
  speaker
    .getCharacteristic(hap.Characteristic.Volume)
    .on('get', (callback) => callback(undefined, controller.speakerVolume ?? 100))
    .on('set', (value, callback) => {
      controller.speakerVolume = Number(value);
      callback();
      controller.emitSpeakerChange?.();
    });
  controller.speakerService = speaker;
  entry.accessory.addService(speaker);
}

function waitFirstChunk(stream: Readable, signal: AbortSignal): Promise<Buffer | null> {
  return new Promise<Buffer | null>((resolve, reject) => {
    const cleanup = () => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('close', onEnd);
      stream.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onData = (chunk: Buffer | Uint8Array) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (!buf.length) return;
      stream.pause();
      cleanup();
      resolve(buf);
    };
    const onEnd = () => {
      cleanup();
      resolve(null);
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      cleanup();
      resolve(null);
    };
    if (signal.aborted) {
      resolve(null);
      return;
    }
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('close', onEnd);
    stream.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function runSingleTalkBurst(
  host: TalkbackBridgeHost,
  entry: Entry,
  state: Live,
  signal: AbortSignal,
): Promise<boolean> {
  let stream: Readable | undefined;
  try {
    ({ stream } = await host.binary(
      state.route,
      { action: 'talk', sessionID: state.request.sessionID },
      signal,
    ));
  } catch (error) {
    if (!signal.aborted) {
      console.warn(
        `[homekit] talkback stream open failed (${entry.cameraId}):`,
        redactHomeKitError(error),
      );
    }
    return false;
  }
  if (!stream) throw failure();
  // Permanent error sink stays attached across waitFirstChunk cleanup and AbortController.abort().
  stream.on('error', () => {});
  if (signal.aborted) {
    stream.destroy();
    return false;
  }
  let firstChunk: Buffer | null;
  try {
    firstChunk = await waitFirstChunk(stream, signal);
  } catch (error) {
    stream.destroy();
    if (!signal.aborted) {
      console.warn(
        `[homekit] talkback stream interrupted (${entry.cameraId}):`,
        redactHomeKitError(error),
      );
    }
    return false;
  }
  if (!firstChunk || signal.aborted) {
    stream.destroy();
    return !signal.aborted;
  }
  const camera = host.registry().cameras.find((item) => item.id === entry.cameraId);
  if (!camera) {
    stream.destroy();
    return false;
  }
  const req = Object.assign(new PassThrough(), { headers: {} as Record<string, string> });
  req.on('error', () => {});
  req.headers = { 'x-haus-client': '1', 'content-type': 'audio/webm' };
  const res = Object.assign(new PassThrough(), { writeHead: () => res, flushHeaders: () => {} });
  res.on('error', () => {});
  res.resume();
  res.writeHead = () => res;
  res.flushHeaders = () => {};
  const stop = () => {
    stream.destroy();
    req.destroy();
    res.destroy();
  };
  signal.addEventListener('abort', stop, { once: true });
  stream.on('error', stop);
  req.write(firstChunk);
  stream.pipe(req);
  stream.resume();
  try {
    await host.talkback.stream(camera, host.registry(), req, res);
    return !signal.aborted;
  } catch (error) {
    if (!signal.aborted) {
      console.warn(
        `[homekit] talkback stream failed (${entry.cameraId}):`,
        redactHomeKitError(error),
      );
    }
    return false;
  } finally {
    signal.removeEventListener('abort', stop);
    stream.off('error', stop);
    stop();
  }
}

/** Keep HomeKit return-audio ready across multiple push-to-talk bursts within one live view. */
export async function runCameraTalkLoop(
  host: TalkbackBridgeHost,
  entry: Entry,
  state: Live,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    const again = await runSingleTalkBurst(host, entry, state, signal);
    if (!again || signal.aborted) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 150);
      timer.unref();
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
}

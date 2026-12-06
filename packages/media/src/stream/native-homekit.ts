/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  NativeCameraSession,
  NativeHomeKitStreamOptions,
  NativeMediaEvent,
} from './native-types.js';

export interface NativeHomeKitHost {
  readonly sessions: Map<string, NativeCameraSession>;
  readonly failed: boolean;
  readonly stopping: boolean;
  send(value: Record<string, unknown>): void;
  waitFor(id: string, eventName: string, timeoutMs?: number): Promise<NativeMediaEvent>;
  reject(id: string, eventName: string): void;
}

const validTrack = (track: NativeHomeKitStreamOptions['video']): boolean =>
  Number.isInteger(track.port) &&
  track.port >= 1 &&
  track.port <= 65535 &&
  Number.isInteger(track.payloadType) &&
  track.payloadType >= 96 &&
  track.payloadType <= 127 &&
  Number.isInteger(track.ssrc) &&
  track.ssrc >= 0 &&
  track.ssrc <= 0xffffffff &&
  /^[a-f0-9]{60}$/i.test(track.keyHex);

/** Starts a direct C++ SRTP/SRTCP live HomeKit stream from a warm H.264 relay. */
export async function startNativeHomeKitStream(
  host: NativeHomeKitHost,
  options: NativeHomeKitStreamOptions,
): Promise<boolean> {
  if (host.failed || host.stopping) return false;
  const session = host.sessions.get(options.sessionId);
  if (!session || session.stopped) return false;
  if (!options.streamId || !validTrack(options.video) || !validTrack(options.audio)) return false;

  const reply = host.waitFor(options.streamId, 'homekit_started', 1500);
  try {
    host.send({
      cmd: 'start_homekit',
      stream_id: options.streamId,
      did: options.sessionId,
      video_port: options.video.port,
      video_pt: options.video.payloadType,
      video_ssrc: options.video.ssrc >>> 0,
      video_key_hex: options.video.keyHex,
      audio_port: options.audio.port,
      audio_pt: options.audio.payloadType,
      audio_ssrc: options.audio.ssrc >>> 0,
      audio_key_hex: options.audio.keyHex,
    });
  } catch {
    host.reject(options.streamId, 'homekit_started');
    return false;
  }

  try {
    const event = await reply;
    return event.started === true;
  } catch {
    return false;
  }
}

/** Stops an active C++ HomeKit SRTP stream if the native media daemon is running. */
export function stopNativeHomeKitStream(host: NativeHomeKitHost, streamId: string): void {
  if (!streamId || host.failed || host.stopping) return;
  try {
    host.send({ cmd: 'stop_homekit', stream_id: streamId });
  } catch {}
}

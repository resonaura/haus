/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type * as Hap from '@homebridge/hap-nodejs';
import type { BridgeOptions, Entry, PacketReply, Route } from '../contracts.js';
import { isLocalMediaNode, redactHomeKitError } from './net.js';

const failure = () => Error('HomeKit media is unavailable. Check the camera worker in Haus.');

export interface RecordingBridgeHost {
  hap: typeof Hap;
  cluster?: BridgeOptions['cluster'];
  sessions: BridgeOptions['sessions'];
  registry: BridgeOptions['registry'];
  activity: BridgeOptions['activity'];
  now: () => number;
  settings(id: string): { enabled: boolean; processor: string };
  cameraActive(entry: Entry): boolean;
  route(entry: Entry, owner: string, live?: boolean): Promise<Route>;
  call<T = { ready: boolean }>(route: Route, input: object, signal?: AbortSignal): Promise<T>;
  release(route: Route): Promise<void>;
  stopRecordingNow(entry: Entry): void;
  updateRecording(entry: Entry): Promise<void>;
}

/** Normalize HAP HKSV recording configuration (including bps-vs-kbps bitrates) into media settings. */
export function buildRecordingProfile(
  configuration: Hap.CameraRecordingConfiguration,
  audio: boolean,
) {
  if (
    !configuration ||
    configuration.videoCodec?.type !== 0 ||
    configuration.audioCodec?.type !== 0
  )
    throw Error('invalid_homekit_recording');
  const [width, height, fps] = configuration.videoCodec.resolution;
  const rawVideoBitrate = configuration.videoCodec.parameters.bitRate;
  const bitrate = rawVideoBitrate > 16000 ? Math.round(rawVideoBitrate / 1000) : rawVideoBitrate;
  const rawAudioBitrate = configuration.audioCodec.bitrate;
  const audioBitrate = Math.max(
    16,
    Math.min(128, Math.round(rawAudioBitrate > 1000 ? rawAudioBitrate / 1000 : rawAudioBitrate)),
  );
  return {
    video: {
      width,
      height,
      fps,
      bitrate,
      profile: configuration.videoCodec.parameters.profile,
      level: configuration.videoCodec.parameters.level,
    },
    fragmentLength: configuration.mediaContainerConfiguration.fragmentLength,
    prebufferLength: configuration.prebufferLength,
    audio,
    audioRate:
      [8000, 16000, 24000, 32000, 44100, 48000][configuration.audioCodec.samplerate] ?? 16000,
    audioBitrate,
  };
}

/** Apply HKSV recording configuration transitions without dropping concurrent generation updates. */
export async function updateHomeKitRecording(host: RecordingBridgeHost, entry: Entry) {
  if (entry.updating || entry.closed) return;
  entry.updating = true;
  try {
    let processed = -1;
    while (!entry.closed && processed !== entry.generation) {
      const generation = entry.generation;
      processed = generation;
      await applyHomeKitRecording(host, entry, generation);
    }
  } finally {
    entry.updating = false;
  }
}

async function applyHomeKitRecording(
  host: RecordingBridgeHost,
  entry: Entry,
  generation: number,
): Promise<void> {
  try {
    const management = entry.controller.recordingManagement;
    const enabled = entry.recordingActive && !!entry.configuration && host.cameraActive(entry);
    if (!enabled) {
      if (entry.recordRoute) {
        for (const stream of entry.recordStreams.values()) stream.abort();
        await host
          .call(entry.recordRoute, { action: 'configure', configuration: null, generation })
          .catch(() => {});
        await host.release(entry.recordRoute);
        entry.recordRoute = undefined;
      }
      entry.prebufferReady = false;
      return;
    }
    const audio = Boolean(
      management.recordingManagementService.getCharacteristic(
        host.hap.Characteristic.RecordingAudioActive,
      ).value,
    );
    const configuration = buildRecordingProfile(entry.configuration!, audio);
    const settings = host.settings(entry.cameraId);
    const fingerprint = JSON.stringify([settings.processor, configuration]);
    const shouldMigrateLocal =
      settings.processor === 'auto' &&
      Boolean(entry.recordRoute?.local) &&
      Boolean(
        host.cluster
          ?.nodes()
          .some(
            (node) =>
              node.enabled &&
              node.roles.includes('stream') &&
              host.cluster?.health.get(node.id)?.remote?.features?.homekitMedia === true,
          ),
      );
    // Never change the negotiated format or active route of a recording already being consumed.
    if (entry.recordStreams.size && (entry.fingerprint !== fingerprint || shouldMigrateLocal))
      return;
    if (!entry.recordRoute || entry.fingerprint !== fingerprint || shouldMigrateLocal) {
      if (entry.recordRoute) {
        await host
          .call(entry.recordRoute, { action: 'configure', configuration: null, generation })
          .catch(() => {});
        await host.release(entry.recordRoute);
        entry.recordRoute = undefined;
      }
      entry.recordRoute = await host.route(entry, entry.owner);
      entry.fingerprint = fingerprint;
    }
    if (entry.recordRoute.node) {
      const source = await host.sessions.ensure(
        host.registry().cameras.find((camera) => camera.id === entry.cameraId)!,
        entry.owner,
      );
      if (
        source.id !== entry.recordRoute.context.sessionId ||
        source.node.id !== entry.recordRoute.node.id
      ) {
        for (const stream of entry.recordStreams.values()) stream.abort();
        entry.recordRoute = {
          node: source.node,
          source,
          name:
            source.node.name || (isLocalMediaNode(source.node.id) ? 'Haus Hub' : source.node.id),
          context: {
            ...entry.recordRoute.context,
            sessionId: source.id,
            address: await host.sessions.advertiseHost(source.node),
          },
        };
      }
    }
    if (generation !== entry.generation || entry.closed) {
      host.stopRecordingNow(entry);
      return;
    }
    const result = await host.call(entry.recordRoute, {
      action: 'configure',
      configuration,
      generation,
    });
    if (generation !== entry.generation || entry.closed) {
      host.stopRecordingNow(entry);
      return;
    }
    entry.prebufferReady = result.ready === true;
    entry.error = undefined;
  } catch (error) {
    console.warn(
      `[homekit] updateRecording failed (${entry.cameraId}):`,
      redactHomeKitError(error),
    );
    entry.error = /Update this NVR/.test(error instanceof Error ? error.message : '')
      ? (error as Error).message
      : 'HomeKit is waiting for an available media worker. Haus keeps the camera’s Apple Home pairing.';
    entry.prebufferReady = false;
    if (entry.recordRoute) {
      await host.release(entry.recordRoute);
      entry.recordRoute = undefined;
    }
  }
}

/** Stream HKSV initialization and fMP4 fragments until activity clears or HomeHub closes the stream. */
export async function* streamHomeKitRecording(
  host: RecordingBridgeHost,
  entry: Entry,
  streamId: number,
  signal?: AbortSignal,
) {
  const abort = new AbortController();
  entry.recordStreams.set(streamId, abort);
  if (!entry.recordRoute && entry.recordingActive && entry.configuration) {
    await host.updateRecording(entry);
  }
  const route = entry.recordRoute;
  if (!route) {
    entry.recordStreams.delete(streamId);
    throw failure();
  }
  const combined = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
  let reader: PacketReply | undefined;
  let fragments = 0;
  try {
    console.log(`[homekit] hksv stream started (${entry.cameraId}, streamId=${streamId})`);
    reader = await host.call<PacketReply>(route, { action: 'open' }, combined);
    yield { data: Buffer.from(reader.data!, 'base64'), isLast: false };
    let cursor = reader.cursor;
    const started = host.now();
    while (!combined.aborted) {
      const packet = await host.call<PacketReply>(
        route,
        { action: 'next', readerId: reader.readerId, cursor },
        combined,
      );
      if (combined.aborted) return;
      if (!packet.data) continue;
      cursor = packet.cursor;
      fragments++;
      if (host.activity.status(entry.cameraId).active) entry.lastActivity = host.now();
      const lastActivity = Math.max(entry.lastActivity ?? 0, started);
      const last = host.now() - lastActivity > 10000 || host.now() - started > 300000;
      yield { data: Buffer.from(packet.data, 'base64'), isLast: last };
      if (last) return;
    }
  } catch (error) {
    if (!combined.aborted) {
      console.warn(`[homekit] HKSV stream failed (${entry.cameraId}):`, redactHomeKitError(error));
    }
    throw error;
  } finally {
    console.log(
      `[homekit] hksv stream finished (${entry.cameraId}, streamId=${streamId}, fragments=${fragments})`,
    );
    entry.recordStreams.delete(streamId);
    if (reader)
      await host.call(route, { action: 'close', readerId: reader.readerId }).catch(() => {});
  }
}

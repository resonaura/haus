/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import type {
  MediaNetworkTrustPolicy,
  MediaProtocolId,
  MediaRouteExecutionStatus,
  PhysicalMediaDevice,
} from '@haus/core/media';
import {
  CastV2SenderClient,
  DlnaControllerClient,
  type AirPlayHapPairingCredentials,
  type DlnaLiveStreamServer,
  FCastOpcode,
  FCastSenderClient,
  HausMediaTransportClient,
  HausWirePacketKind,
  type MediaRuntime,
} from '@haus/media';
import { openAirPlayClientWithFallback } from './airplay-helper.js';
import {
  attachHausNativeTimingFeedback,
  parseCastMediaStatusFeedback,
  parseFCastPlaybackFeedback,
  startDlnaPositionPoller,
  type SinkTimingFeedbackEvent,
  type SinkTimingFeedbackListener,
} from './sync/feedback.js';
import { attachLocalOrBluetoothOutput } from './sync/local-output-adapter.js';

export interface InternalPooledSession {
  readonly key: string;
  readonly deviceId: string;
  readonly protocol: MediaProtocolId;
  readonly owners: Set<string>;
  readonly feedbackListeners: Set<SinkTimingFeedbackListener>;
  status: MediaRouteExecutionStatus;
  confirmedPlaying: boolean;
  framesWritten: number;
  lastError?: string;
  writeImpl: (samples: Float32Array, frames: number, ptsUs: number) => Promise<void>;
  volumeImpl: (volumePct: number, muted?: boolean) => Promise<void>;
  flushImpl: () => Promise<void>;
  closeImpl: () => Promise<void>;
}

export async function openPooledProtocolSession(input: {
  readonly key: string;
  readonly device: PhysicalMediaDevice;
  readonly protocol: MediaProtocolId;
  readonly host: string;
  readonly port: number;
  readonly sourceLabel: string;
  readonly sampleRate: number;
  readonly channels: number;
  readonly trustPolicy: MediaNetworkTrustPolicy;
  readonly runtime: MediaRuntime;
  readonly defaultSharedSecret: string;
  readonly peerSecrets: ReadonlyMap<
    string,
    { readonly sessionId: string; readonly sharedSecret: string }
  >;
  readonly loopbackSinks: ReadonlyMap<string, string>;
  readonly getAirPlayPairing?: (
    deviceId: string,
    host: string,
    port: number,
  ) => AirPlayHapPairingCredentials | undefined;
  readonly softwareVolumeUpstream?: boolean;
  readonly ensureLiveStreamServer: (
    targetHost: string,
    sampleRate: number,
    channels: number,
  ) => Promise<{ readonly server: DlnaLiveStreamServer; readonly advertiseHost: string }>;
  readonly onEmit: (session: InternalPooledSession) => void;
}): Promise<InternalPooledSession> {
  const session: InternalPooledSession = {
    key: input.key,
    deviceId: input.device.id,
    protocol: input.protocol,
    owners: new Set<string>(),
    feedbackListeners: new Set<SinkTimingFeedbackListener>(),
    status: 'connecting',
    confirmedPlaying: false,
    framesWritten: 0,
    writeImpl: async () => undefined,
    volumeImpl: async () => undefined,
    flushImpl: async () => undefined,
    closeImpl: async () => undefined,
  };
  const emit = () => input.onEmit(session);
  const emitFeedback = (event: SinkTimingFeedbackEvent) => {
    for (const listener of session.feedbackListeners) listener(event);
  };

  if (input.protocol === 'haus-native') {
    if (input.port <= 0) throw new Error(`haus_native_missing_port:${input.device.id}`);
    const creds = input.peerSecrets.get(input.device.id) ?? {
      sessionId: input.device.id,
      sharedSecret: input.defaultSharedSecret,
    };
    const client = new HausMediaTransportClient({
      sessionId: creds.sessionId,
      sharedSecret: creds.sharedSecret,
      host: input.host,
      port: input.port,
    });
    await client.connect();
    session.status = 'negotiating';
    emit();
    client.send({
      kind: HausWirePacketKind.Hello,
      flags: 0,
      ptsUs: 0n,
      payload: Buffer.from(
        JSON.stringify({
          sessionId: creds.sessionId,
          sampleRate: input.sampleRate,
          channels: input.channels,
          connectedAtMs: Date.now(),
          nonce: randomUUID(),
        }),
        'utf8',
      ),
    });
    const timingBridge = attachHausNativeTimingFeedback({
      deviceId: input.device.id,
      sampleRate: input.sampleRate,
      client,
      emit: emitFeedback,
    });
    session.status = 'buffering';
    session.writeImpl = async (samples, _frames, ptsUs) => {
      client.sendPcm(samples, BigInt(Math.max(0, Math.round(ptsUs))));
      session.status = 'playing';
      session.confirmedPlaying = true;
    };
    session.volumeImpl = async (volumePct, muted = false) => {
      client.send({
        kind: HausWirePacketKind.ControlJson,
        flags: 0,
        ptsUs: 0n,
        payload: Buffer.from(
          JSON.stringify({ type: 'volume', volumePct, muted: Boolean(muted) }),
          'utf8',
        ),
      });
    };
    session.closeImpl = async () => {
      timingBridge.stop();
      try {
        client.send({
          kind: HausWirePacketKind.Goodbye,
          flags: 0,
          ptsUs: 0n,
          payload: Buffer.alloc(0),
        });
      } catch {
        // Socket may already be closed
      }
      client.close();
    };
    return session;
  }

  if (input.protocol === 'airplay1' || input.protocol === 'airplay2') {
    if (input.port <= 0) throw new Error(`airplay_missing_port:${input.device.id}`);
    const isLoopback =
      input.host === '127.0.0.1' || input.host === '::1' || input.host === 'localhost';
    session.status = 'negotiating';
    emit();

    const sender = await openAirPlayClientWithFallback({
      protocol: input.protocol,
      host: input.host,
      port: input.port,
      sampleRate: input.sampleRate,
      trustPolicy: input.trustPolicy,
      isLoopback,
      pairingCredentials: input.getAirPlayPairing?.(input.device.id, input.host, input.port),
    });

    let airplayReported = false;
    session.status = 'buffering';
    session.writeImpl = async (samples) => {
      sender.sendAudioFrame(samples);
      session.status = 'playing';
      session.confirmedPlaying = true;
      if (!airplayReported) {
        airplayReported = true;
        const reportedMs = sender.getReportedAudioLatencyMs?.();
        emitFeedback({
          kind: 'transport-latency',
          deviceId: input.device.id,
          protocol: input.protocol,
          latencyMs: reportedMs ?? null,
          uncertaintyMs: reportedMs !== undefined ? 15 : 80,
          component: 'receiver-prebuffer',
          provenance: reportedMs !== undefined ? 'reported' : 'unknown',
          source:
            reportedMs !== undefined
              ? 'airplay-record-audio-latency'
              : 'airplay-latency-unreported',
          observedAtMs: Date.now(),
        });
      }
    };
    session.volumeImpl = async (volumePct, muted = false) =>
      sender.setVolumePct(muted ? 0 : volumePct);
    session.closeImpl = async () => sender.close();
    return session;
  }

  if (input.protocol === 'dlna') {
    if (input.port <= 0) throw new Error(`dlna_missing_port:${input.device.id}`);
    const { server: liveSrv, advertiseHost } = await input.ensureLiveStreamServer(
      input.host,
      input.sampleRate,
      input.channels,
    );
    const streamId = `dlna-${randomUUID()}`;
    const streamUrl = liveSrv.streamUrl(streamId, advertiseHost);
    const ctrl = new DlnaControllerClient(
      `http://${input.host}:${input.port}/upnp/control/AVTransport`,
      `http://${input.host}:${input.port}/upnp/control/RenderingControl`,
      input.trustPolicy,
    );
    let startedPlay: Promise<void> | undefined;
    let dlnaPoller: { readonly stop: () => void } | undefined;

    session.status = 'buffering';
    session.writeImpl = async (samples) => {
      liveSrv.pushFloat32Interleaved(streamId, samples);
      if (!startedPlay) {
        session.status = 'negotiating';
        emit();
        startedPlay = (async () => {
          await ctrl.setAvTransportUri({
            title: input.sourceLabel,
            mimeType: 'audio/wav',
            streamUrl,
          });
          await ctrl.play();
          const state = await ctrl.getTransportState().catch(() => 'UNKNOWN');
          session.status = state === 'PLAYING' ? 'playing' : 'transmitting';
          session.confirmedPlaying = state === 'PLAYING' || liveSrv.hasConnectedClients(streamId);
          dlnaPoller = startDlnaPositionPoller({
            deviceId: input.device.id,
            ctrl,
            getExpectedMediaPositionSec: () =>
              session.framesWritten / Math.max(1, input.sampleRate),
            emit: emitFeedback,
          });
        })();
      }
      await startedPlay;
      if (liveSrv.hasConnectedClients(streamId)) {
        session.status = 'playing';
        session.confirmedPlaying = true;
      }
    };
    session.volumeImpl = async (volumePct, muted = false) => ctrl.setVolume(muted ? 0 : volumePct);
    session.flushImpl = async () => liveSrv.endStream(streamId);
    session.closeImpl = async () => {
      dlnaPoller?.stop();
      liveSrv.endStream(streamId);
      await ctrl.stop().catch(() => undefined);
    };
    return session;
  }

  if (input.protocol === 'cast') {
    if (input.port <= 0) throw new Error(`cast_missing_port:${input.device.id}`);
    const { server: liveSrv, advertiseHost } = await input.ensureLiveStreamServer(
      input.host,
      input.sampleRate,
      input.channels,
    );
    const streamId = `cast-${randomUUID()}`;
    const streamUrl = liveSrv.streamUrl(streamId, advertiseHost);
    const client = new CastV2SenderClient({
      host: input.host,
      port: input.port,
      trustPolicy: input.trustPolicy,
      onMessage: (msg) =>
        parseCastMediaStatusFeedback({
          deviceId: input.device.id,
          msg,
          expectedMediaPositionSec: session.framesWritten / Math.max(1, input.sampleRate),
          emit: emitFeedback,
        }),
    });
    await client.connect();
    session.status = 'negotiating';
    emit();
    const { transportId } = await client.launchAndWait();
    let loadPromise: Promise<void> | undefined;
    let loadError: Error | undefined;
    let castStatusTimer: ReturnType<typeof setInterval> | undefined;

    session.status = 'buffering';
    session.writeImpl = async (samples) => {
      if (loadError) throw loadError;
      liveSrv.pushFloat32Interleaved(streamId, samples);
      if (!loadPromise) {
        loadPromise = client
          .loadMedia({
            transportId,
            contentId: streamUrl,
            contentType: 'audio/wav',
            title: input.sourceLabel,
            streamType: 'LIVE',
          })
          .then(() => {
            session.status = 'playing';
            session.confirmedPlaying = true;
            castStatusTimer = setInterval(() => {
              try {
                client.getMediaStatus(transportId);
              } catch {
                // Socket may be closed
              }
            }, 2000);
            castStatusTimer.unref();
            emit();
          })
          .catch((err: unknown) => {
            loadError = err instanceof Error ? err : new Error(String(err));
            session.status = 'failed';
            session.confirmedPlaying = false;
            session.lastError = loadError.message;
            emit();
          });
      }
      if (liveSrv.hasConnectedClients(streamId)) {
        session.status = 'playing';
        session.confirmedPlaying = true;
      }
    };
    session.volumeImpl = async (volumePct, muted = false) => {
      client.setVolume(muted ? 0 : Math.max(0, Math.min(1, volumePct / 100)), Boolean(muted));
    };
    session.flushImpl = async () => {
      if (loadPromise) await loadPromise;
      liveSrv.endStream(streamId);
      if (loadError) throw loadError;
    };
    session.closeImpl = async () => {
      if (castStatusTimer) clearInterval(castStatusTimer);
      liveSrv.endStream(streamId);
      try {
        client.stopMedia(transportId);
      } catch {
        // Ignore if already disconnected
      }
      client.close();
    };
    return session;
  }

  if (input.protocol === 'fcast') {
    if (input.port <= 0) throw new Error(`fcast_missing_port:${input.device.id}`);
    const { server: liveSrv, advertiseHost } = await input.ensureLiveStreamServer(
      input.host,
      input.sampleRate,
      input.channels,
    );
    const streamId = `fcast-${randomUUID()}`;
    const streamUrl = liveSrv.streamUrl(streamId, advertiseHost);
    let played = false;
    const client = new FCastSenderClient({
      host: input.host,
      port: input.port,
      trustPolicy: input.trustPolicy,
      onPacket: (pkt) => {
        if (pkt.opcode === FCastOpcode.PlaybackUpdate) {
          const state = (pkt.body as { state?: number } | undefined)?.state;
          if (state === 1) {
            session.status = 'playing';
            session.confirmedPlaying = true;
            emit();
          }
          parseFCastPlaybackFeedback({
            deviceId: input.device.id,
            body: pkt.body,
            expectedMediaPositionSec: session.framesWritten / Math.max(1, input.sampleRate),
            emit: emitFeedback,
          });
        } else if (pkt.opcode === FCastOpcode.PlaybackError) {
          session.status = 'failed';
          session.confirmedPlaying = false;
          session.lastError = String(
            (pkt.body as { message?: string } | undefined)?.message ?? 'fcast_playback_error',
          );
          emit();
        }
      },
    });
    await client.connect();
    session.status = 'buffering';
    session.writeImpl = async (samples) => {
      liveSrv.pushFloat32Interleaved(streamId, samples);
      if (!played) {
        played = true;
        session.status = 'transmitting';
        client.play({
          container: 'audio/wav',
          url: streamUrl,
          metadata: { title: input.sourceLabel },
        });
      }
      if (liveSrv.hasConnectedClients(streamId)) {
        session.status = 'playing';
        session.confirmedPlaying = true;
      }
    };
    session.volumeImpl = async (volumePct, muted = false) => {
      client.setVolume(muted ? 0 : Math.max(0, Math.min(1, volumePct / 100)));
    };
    session.flushImpl = async () => liveSrv.endStream(streamId);
    session.closeImpl = async () => {
      liveSrv.endStream(streamId);
      try {
        client.stop();
      } catch {
        // Ignore if already disconnected
      }
      client.close();
    };
    return session;
  }

  if (input.protocol === 'physical' || input.protocol === 'bluetooth') {
    await attachLocalOrBluetoothOutput({
      device: input.device,
      protocol: input.protocol,
      sampleRate: input.sampleRate,
      channels: input.channels,
      runtime: input.runtime,
      loopbackSinkPath: input.loopbackSinks.get(input.device.id),
      softwareVolumeUpstream: input.softwareVolumeUpstream,
      session,
      emitFeedback,
    });
    return session;
  }

  session.status = 'transmitting';
  return session;
}

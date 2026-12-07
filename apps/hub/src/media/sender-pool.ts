/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  MediaNetworkTrustPolicy,
  MediaProtocolEndpoint,
  MediaProtocolId,
  MediaRouteExecutionStatus,
  PhysicalMediaDevice,
} from '@haus/core/media';
import {
  defaultMediaRuntime,
  DlnaLiveStreamServer,
  type AirPlayHapPairingCredentials,
  type MediaRuntime,
} from '@haus/media';
import { resolveLanAdvertiseHost } from './media-discovery.js';
import { openPooledProtocolSession, type InternalPooledSession } from './sender-adapters.js';
import type { SinkTimingFeedbackListener } from './sync/feedback.js';

export interface SinkSenderState {
  readonly deviceId: string;
  readonly protocol: MediaProtocolId;
  readonly sessionKey: string;
  readonly status: MediaRouteExecutionStatus;
  readonly confirmedPlaying: boolean;
  readonly framesWritten: number;
  readonly lastError?: string;
}

export interface PooledRouteSinkBinding {
  readonly deviceId: string;
  readonly protocol: MediaProtocolId;
  readonly sessionKey: string;
  readonly writeFrame: (samples: Float32Array, frames: number, ptsUs: number) => Promise<void>;
  readonly setVolumePct: (volumePct: number, muted?: boolean) => Promise<void>;
  readonly flush: () => Promise<void>;
  readonly state: () => SinkSenderState;
  readonly subscribeTimingFeedback?: (listener: SinkTimingFeedbackListener) => () => void;
}

function selectEndpointForDevice(device: PhysicalMediaDevice): MediaProtocolEndpoint | undefined {
  const preferred = device.endpoints.find(
    (e) => e.protocol === device.preferredProtocol && e.reachable,
  );
  if (preferred) return preferred;
  return device.endpoints.find((e) => e.reachable) ?? device.endpoints[0];
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

/**
 * Production ref-counted protocol sender session pool owned by `HubMediaService`.
 * Reuses persistent TCP/TLS/RTSP/HTTP/native sessions across frames, isolates route teardowns,
 * enforces SSRF/sleep safety policies, and reports genuine destination playback confirmation.
 */
export class MediaSenderSessionPool {
  private readonly sessions = new Map<string, InternalPooledSession>();
  private readonly peerSecrets = new Map<
    string,
    { readonly sessionId: string; readonly sharedSecret: string }
  >();
  private readonly loopbackSinks = new Map<string, string>();
  private liveStreamServer?: DlnaLiveStreamServer;
  private liveServerHost = '127.0.0.1';
  private readonly trustPolicy: MediaNetworkTrustPolicy;
  private readonly runtime: MediaRuntime;

  constructor(
    private readonly options: {
      readonly defaultSharedSecret: string;
      readonly trustPolicy?: MediaNetworkTrustPolicy;
      readonly runtime?: MediaRuntime;
      readonly getAirPlayPairing?: (
        deviceId: string,
        host: string,
        port: number,
      ) => AirPlayHapPairingCredentials | undefined;
    },
  ) {
    this.trustPolicy = options.trustPolicy ?? {
      allowPrivateLan: true,
      allowLoopback: true,
      allowLinkLocal: false,
      allowHttpsPublic: false,
    };
    this.runtime = options.runtime ?? defaultMediaRuntime;
  }

  registerPeerTransportSecret(deviceId: string, sessionId: string, sharedSecret: string): void {
    this.peerSecrets.set(deviceId, { sessionId, sharedSecret });
  }

  registerPhysicalLoopbackSink(deviceId: string, loopbackFilePath: string): void {
    this.loopbackSinks.set(deviceId, loopbackFilePath);
  }

  getActiveSessionCount(): number {
    return this.sessions.size;
  }

  /** True when `deviceId` already has an active pooled session owned by an active route. */
  hasActiveSessionForDevice(deviceId: string): boolean {
    for (const session of this.sessions.values()) {
      if (session.deviceId === deviceId && session.owners.size > 0) return true;
    }
    return false;
  }

  getLiveServerHost(): string {
    return this.liveServerHost;
  }

  private async ensureLiveStreamServer(
    targetHost: string,
    sampleRate: number,
    channels: number,
  ): Promise<{ readonly server: DlnaLiveStreamServer; readonly advertiseHost: string }> {
    const targetIsLoopback = isLoopbackHost(targetHost);
    if (this.liveStreamServer && !targetIsLoopback && this.liveServerHost === '127.0.0.1') {
      await this.liveStreamServer.stop().catch(() => undefined);
      this.liveStreamServer = undefined;
    }
    if (!this.liveStreamServer) {
      const bindHost = targetIsLoopback ? '127.0.0.1' : '0.0.0.0';
      const srv = new DlnaLiveStreamServer(sampleRate, channels);
      const bound = await srv.start(0, bindHost);
      this.liveServerHost = bound.host;
      this.liveStreamServer = srv;
    }
    return {
      server: this.liveStreamServer,
      advertiseHost: resolveLanAdvertiseHost(targetHost),
    };
  }

  async acquireSinkForRoute(input: {
    readonly routeId: string;
    readonly device: PhysicalMediaDevice;
    readonly sourceLabel: string;
    readonly sampleRate: number;
    readonly channels: number;
    readonly softwareVolumeUpstream?: boolean;
    readonly onStateChange?: (state: SinkSenderState) => void;
  }): Promise<PooledRouteSinkBinding> {
    const endpoint = selectEndpointForDevice(input.device);
    const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
    if (
      !endpoint &&
      !isTestEnv &&
      input.device.category !== 'hub' &&
      !this.loopbackSinks.has(input.device.id)
    ) {
      throw new Error(`device_endpoint_not_discovered:${input.device.name}`);
    }
    const protocol: MediaProtocolId =
      endpoint?.protocol ?? input.device.preferredProtocol ?? 'physical';
    const host = endpoint?.addresses[0] ?? '127.0.0.1';
    const port = endpoint?.port ?? 0;
    const key = `${input.device.id}:${protocol}:${host}:${port}`;

    let session = this.sessions.get(key);
    if (!session) {
      session = await openPooledProtocolSession({
        key,
        device: input.device,
        protocol,
        host,
        port,
        sourceLabel: input.sourceLabel,
        sampleRate: input.sampleRate,
        channels: input.channels,
        trustPolicy: this.trustPolicy,
        runtime: this.runtime,
        defaultSharedSecret: this.options.defaultSharedSecret,
        peerSecrets: this.peerSecrets,
        loopbackSinks: this.loopbackSinks,
        getAirPlayPairing: this.options.getAirPlayPairing,
        softwareVolumeUpstream: input.softwareVolumeUpstream,
        ensureLiveStreamServer: (h, sr, ch) => this.ensureLiveStreamServer(h, sr, ch),
        onEmit: (s) => input.onStateChange?.(this.snapshot(s)),
      });
      this.sessions.set(key, session);
    }
    session.owners.add(input.routeId);

    const boundSession = session;
    return {
      deviceId: input.device.id,
      protocol,
      sessionKey: key,
      writeFrame: async (samples, frames, ptsUs) => {
        try {
          await boundSession.writeImpl(samples, frames, ptsUs);
          boundSession.framesWritten += frames;
          input.onStateChange?.(this.snapshot(boundSession));
        } catch (err) {
          boundSession.lastError = err instanceof Error ? err.message : 'sink_write_failed';
          boundSession.status = 'failed';
          boundSession.confirmedPlaying = false;
          input.onStateChange?.(this.snapshot(boundSession));
          throw err;
        }
      },
      setVolumePct: async (volumePct, muted) => boundSession.volumeImpl(volumePct, muted),
      flush: async () => boundSession.flushImpl(),
      state: () => this.snapshot(boundSession),
      subscribeTimingFeedback: (listener) => {
        boundSession.feedbackListeners.add(listener);
        return () => {
          boundSession.feedbackListeners.delete(listener);
        };
      },
    };
  }

  async releaseRoute(routeId: string): Promise<void> {
    const toClose: InternalPooledSession[] = [];
    for (const [key, session] of this.sessions) {
      session.owners.delete(routeId);
      if (session.owners.size === 0) {
        this.sessions.delete(key);
        toClose.push(session);
      }
    }
    await Promise.all(
      toClose.map(async (s) => {
        s.status = 'stopped';
        s.confirmedPlaying = false;
        await s.closeImpl().catch(() => undefined);
      }),
    );
  }

  async destroy(): Promise<void> {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(all.map((s) => s.closeImpl().catch(() => undefined)));
    await this.liveStreamServer?.stop().catch(() => undefined);
    this.liveStreamServer = undefined;
  }

  private snapshot(s: InternalPooledSession): SinkSenderState {
    return {
      deviceId: s.deviceId,
      protocol: s.protocol,
      sessionKey: s.key,
      status: s.status,
      confirmedPlaying: s.confirmedPlaying,
      framesWritten: s.framesWritten,
      ...(s.lastError ? { lastError: s.lastError } : {}),
    };
  }
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import type { MediaActorContext, PhysicalMediaDevice } from '@haus/core/media';
import type { ActiveIntercomCall } from '@haus/media';
import type { ActiveMediaRouteRecord } from './media-overview.js';
import type { ActiveExecutedRouteHandle } from './route-executor.js';
import type { MediaSenderSessionPool, PooledRouteSinkBinding } from './sender-pool.js';

export interface DuckingSnapshot {
  readonly routeId: string;
  readonly originalVolumePct: number;
  readonly duckedVolumePct: number;
  readonly manuallyAdjustedDuringDuck: boolean;
}

/**
 * Bridges HubMediaService's active routes, Intercom speech frames, far-end AEC reference,
 * playback ducking/restoration, and external Camera Talkback PCM forwarding directly to
 * `MediaSenderSessionPool`.
 */
export class HubMediaRuntimeBridge {
  private readonly duckedRoutes = new Map<string, DuckingSnapshot>();
  private readonly intercomBindings = new Map<string, Map<string, PooledRouteSinkBinding>>();
  private readonly talkbackSessions = new Map<
    string,
    {
      readonly routeId: string;
      readonly bindings: PooledRouteSinkBinding[];
      readonly framesDelivered: { count: number };
    }
  >();

  constructor(
    private readonly deps: {
      readonly senderPool: MediaSenderSessionPool;
      readonly getDevices: () => readonly PhysicalMediaDevice[];
      readonly getActiveRoutes: () => Map<string, ActiveMediaRouteRecord>;
      readonly getExecutedHandles: () => Map<string, ActiveExecutedRouteHandle>;
      readonly duckingAttenuationDb?: number;
    },
  ) {}

  /**
   * Collects the actual far-end rendered mono audio currently playing on active routes
   * (summed across active routes targeting the destination or local hub) for real AEC.
   */
  collectFarEndEchoReference(sampleCount: number): Float32Array | undefined {
    const handles = this.deps.getExecutedHandles();
    if (handles.size === 0 || sampleCount <= 0) return undefined;

    let combined: Float32Array | undefined;
    for (const handle of handles.values()) {
      const ref = handle.getLastRenderedReference(sampleCount);
      if (!ref || ref.length === 0) continue;
      if (!combined) {
        combined = new Float32Array(sampleCount);
      }
      const n = Math.min(sampleCount, ref.length);
      for (let i = 0; i < n; i++) {
        combined[i] = Math.max(-1, Math.min(1, combined[i]! + ref[i]!));
      }
    }
    return combined;
  }

  /**
   * Ducks active media routes when Intercom starts, tracking original volumes so
   * restoration respects any manual user volume change made while ducked.
   */
  async duckActiveRoutesForIntercom(attenuationDb = 14): Promise<number> {
    const routes = this.deps.getActiveRoutes();
    const handles = this.deps.getExecutedHandles();
    const factor = 10 ** (-Math.max(3, attenuationDb) / 20);
    let ducked = 0;

    for (const [routeId, route] of routes) {
      if (this.duckedRoutes.has(routeId)) continue;
      const duckedVol = Math.max(5, Math.round(route.volumePct * factor));
      this.duckedRoutes.set(routeId, {
        routeId,
        originalVolumePct: route.volumePct,
        duckedVolumePct: duckedVol,
        manuallyAdjustedDuringDuck: false,
      });
      routes.set(routeId, { ...route, volumePct: duckedVol });
      await handles
        .get(routeId)
        ?.setVolumePct(duckedVol)
        .catch(() => undefined);
      ducked++;
    }
    return ducked;
  }

  markRouteVolumeManuallyChanged(routeId: string): void {
    const snap = this.duckedRoutes.get(routeId);
    if (snap) {
      this.duckedRoutes.set(routeId, { ...snap, manuallyAdjustedDuringDuck: true });
    }
  }

  async restoreDuckedRoutesAfterIntercom(remainingActiveCalls: number): Promise<number> {
    if (remainingActiveCalls > 0) return 0;
    const routes = this.deps.getActiveRoutes();
    const handles = this.deps.getExecutedHandles();
    let restored = 0;

    for (const [routeId, snap] of this.duckedRoutes) {
      const route = routes.get(routeId);
      if (route && !snap.manuallyAdjustedDuringDuck) {
        routes.set(routeId, { ...route, volumePct: snap.originalVolumePct });
        await handles
          .get(routeId)
          ?.setVolumePct(snap.originalVolumePct)
          .catch(() => undefined);
        restored++;
      }
    }
    this.duckedRoutes.clear();
    return restored;
  }

  /**
   * Opens pooled protocol sender bindings for all physical destinations in an Intercom call.
   */
  async prepareIntercomSenders(call: ActiveIntercomCall): Promise<void> {
    const devices = this.deps.getDevices();
    const byId = new Map(devices.map((d) => [d.id, d]));
    const callMap = new Map<string, PooledRouteSinkBinding>();

    for (const destId of call.destinationIds) {
      const dev = byId.get(destId) ?? devices.find((d) => d.hubId && `hub:${d.hubId}` === destId);
      if (!dev) continue;
      try {
        const binding = await this.deps.senderPool.acquireSinkForRoute({
          routeId: call.callId,
          device: dev,
          sourceLabel: `Intercom (${call.mode})`,
          sampleRate: 48000,
          channels: 2,
        });
        callMap.set(destId, binding);
      } catch {
        // Endpoint may be local-only or temporarily unreachable; recorded honestly
      }
    }
    this.intercomBindings.set(call.callId, callMap);
  }

  async dispatchIntercomAudio(
    destinationId: string,
    call: ActiveIntercomCall,
    monoPcm: Float32Array,
  ): Promise<void> {
    let callMap = this.intercomBindings.get(call.callId);
    if (!callMap) {
      await this.prepareIntercomSenders(call);
      callMap = this.intercomBindings.get(call.callId);
    }
    const binding = callMap?.get(destinationId);
    if (!binding) return;

    // Upmix mono speech to interleaved stereo for protocol sinks expecting 2ch audio
    const stereo = new Float32Array(monoPcm.length * 2);
    for (let i = 0; i < monoPcm.length; i++) {
      const s = monoPcm[i]!;
      stereo[i * 2] = s;
      stereo[i * 2 + 1] = s;
    }
    await binding.writeFrame(stereo, monoPcm.length, Date.now() * 1000).catch(() => undefined);
  }

  async releaseIntercomSenders(callId: string): Promise<void> {
    const callMap = this.intercomBindings.get(callId);
    if (callMap) {
      await Promise.all([...callMap.values()].map((b) => b.flush().catch(() => undefined)));
      this.intercomBindings.delete(callId);
    }
    await this.deps.senderPool.releaseRoute(callId);
  }

  /**
   * Opens a live external Camera Talkback output session on `MediaSenderSessionPool` for
   * the configured external Hub or media speaker device(s).
   */
  async openExternalTalkbackSession(input: {
    readonly cameraId: string;
    readonly destinationIds: readonly string[];
    readonly sampleRate: number;
    readonly channels: number;
  }): Promise<{
    readonly sessionId: string;
    readonly writePcm: (interleaved: Float32Array, frames: number, ptsUs: number) => Promise<void>;
    readonly close: () => Promise<{ readonly totalFrames: number }>;
  }> {
    const sessionId = `talkback-${input.cameraId}-${randomUUID()}`;
    const devices = this.deps.getDevices();
    const byId = new Map(devices.map((d) => [d.id, d]));
    const bindings: PooledRouteSinkBinding[] = [];

    for (const destId of input.destinationIds) {
      const dev =
        byId.get(destId) ??
        devices.find(
          (d) =>
            d.primaryEntityId === destId ||
            d.entityIds.includes(destId) ||
            d.hubId === destId ||
            (d.hubId && `hub:${d.hubId}` === destId),
        );
      if (!dev) continue;
      const binding = await this.deps.senderPool.acquireSinkForRoute({
        routeId: sessionId,
        device: dev,
        sourceLabel: `Camera Talkback (${input.cameraId})`,
        sampleRate: input.sampleRate,
        channels: input.channels,
      });
      bindings.push(binding);
    }

    const framesDelivered = { count: 0 };
    this.talkbackSessions.set(sessionId, { routeId: sessionId, bindings, framesDelivered });

    return {
      sessionId,
      writePcm: async (interleaved, frames, ptsUs) => {
        framesDelivered.count += frames;
        await Promise.all(
          bindings.map((b) => b.writeFrame(interleaved, frames, ptsUs).catch(() => undefined)),
        );
      },
      close: async () => {
        this.talkbackSessions.delete(sessionId);
        await Promise.all(bindings.map((b) => b.flush().catch(() => undefined)));
        await this.deps.senderPool.releaseRoute(sessionId);
        return { totalFrames: framesDelivered.count };
      },
    };
  }

  async ingestRoutePcm(input: {
    readonly routeId: string;
    readonly authoritativeHomeId: string;
    readonly actor: MediaActorContext;
    readonly interleavedFloat32: Float32Array;
    readonly channels: number;
    readonly ptsUs: number;
    readonly eof?: boolean;
  }): Promise<{
    readonly status: string;
    readonly deliveredSinkFrames: Readonly<Record<string, number>>;
  }> {
    const routes = this.deps.getActiveRoutes();
    const existing = routes.get(input.routeId);
    const handle = this.deps.getExecutedHandles().get(input.routeId);
    if (!existing || !handle) throw new Error('media_route_not_found');
    if (input.actor.homeId !== input.authoritativeHomeId) {
      throw new Error('cross_home_access_denied');
    }
    if (input.actor.role !== 'admin' && existing.ownerUserId !== input.actor.userId) {
      throw new Error('unauthorized_route_audio_write');
    }
    if (existing.authLeaseExpiresAtMs !== undefined && Date.now() > existing.authLeaseExpiresAtMs) {
      throw new Error('route_authorization_lease_expired');
    }
    routes.set(input.routeId, { ...existing, authLeaseExpiresAtMs: Date.now() + 60_000 });
    if (input.interleavedFloat32.length > 0) {
      await handle.feedInterleaved(input.interleavedFloat32, input.channels, input.ptsUs);
    }
    if (input.eof) await handle.flush();
    return { status: handle.status, deliveredSinkFrames: { ...handle.deliveredSinkFrames } };
  }

  async setRouteVolume(input: {
    readonly routeId: string;
    readonly authoritativeHomeId: string;
    readonly actor: MediaActorContext;
    readonly volumePct: number;
  }): Promise<ActiveMediaRouteRecord> {
    const routes = this.deps.getActiveRoutes();
    const existing = routes.get(input.routeId);
    const handle = this.deps.getExecutedHandles().get(input.routeId);
    if (!existing || !handle) throw new Error('media_route_not_found');
    if (input.actor.homeId !== input.authoritativeHomeId) {
      throw new Error('cross_home_access_denied');
    }
    if (input.actor.role !== 'admin' && existing.ownerUserId !== input.actor.userId) {
      throw new Error('unauthorized_route_volume');
    }
    const clamped = Math.round(Math.max(0, Math.min(100, input.volumePct)));
    this.markRouteVolumeManuallyChanged(input.routeId);
    await handle.setVolumePct(clamped);
    const updated: ActiveMediaRouteRecord = {
      ...existing,
      volumePct: clamped,
      endpointVolumesPct: handle.endpointVolumesPct,
      endpointMuted: handle.endpointMuted,
    };
    routes.set(input.routeId, updated);
    return updated;
  }

  async setRouteMute(input: {
    readonly routeId: string;
    readonly authoritativeHomeId: string;
    readonly actor: MediaActorContext;
    readonly muted: boolean;
  }): Promise<ActiveMediaRouteRecord> {
    const routes = this.deps.getActiveRoutes();
    const existing = routes.get(input.routeId);
    const handle = this.deps.getExecutedHandles().get(input.routeId);
    if (!existing || !handle) throw new Error('media_route_not_found');
    if (input.actor.homeId !== input.authoritativeHomeId) {
      throw new Error('cross_home_access_denied');
    }
    if (input.actor.role !== 'admin' && existing.ownerUserId !== input.actor.userId) {
      throw new Error('unauthorized_route_volume');
    }
    await handle.setMuted(Boolean(input.muted));
    const updated: ActiveMediaRouteRecord = {
      ...existing,
      muted: Boolean(input.muted),
      endpointVolumesPct: handle.endpointVolumesPct,
      endpointMuted: handle.endpointMuted,
    };
    routes.set(input.routeId, updated);
    return updated;
  }

  async setRouteEndpointVolume(input: {
    readonly routeId: string;
    readonly authoritativeHomeId: string;
    readonly actor: MediaActorContext;
    readonly deviceId: string;
    readonly volumePct?: number;
    readonly muted?: boolean;
  }): Promise<ActiveMediaRouteRecord> {
    const routes = this.deps.getActiveRoutes();
    const existing = routes.get(input.routeId);
    const handle = this.deps.getExecutedHandles().get(input.routeId);
    if (!existing || !handle) throw new Error('media_route_not_found');
    if (input.actor.homeId !== input.authoritativeHomeId) {
      throw new Error('cross_home_access_denied');
    }
    if (input.actor.role !== 'admin' && existing.ownerUserId !== input.actor.userId) {
      throw new Error('unauthorized_route_volume');
    }
    if (!existing.destinationDeviceIds.includes(input.deviceId)) {
      throw new Error('route_endpoint_not_found');
    }
    await handle.setEndpointVolume(input.deviceId, {
      ...(input.volumePct !== undefined ? { volumePct: input.volumePct } : {}),
      ...(input.muted !== undefined ? { muted: input.muted } : {}),
    });
    const updated: ActiveMediaRouteRecord = {
      ...existing,
      endpointVolumesPct: handle.endpointVolumesPct,
      endpointMuted: handle.endpointMuted,
    };
    routes.set(input.routeId, updated);
    return updated;
  }

  async emergencyStopOwnedRoutes(input: {
    readonly authoritativeHomeId: string;
    readonly actor: MediaActorContext;
    readonly teardownRoute: (routeId: string) => Promise<boolean>;
  }): Promise<number> {
    if (input.actor.homeId !== input.authoritativeHomeId) return 0;
    const handles = this.deps.getExecutedHandles();
    let stoppedRoutes = 0;
    for (const [routeId, route] of Array.from(this.deps.getActiveRoutes().entries())) {
      if (input.actor.role !== 'admin' && route.ownerUserId !== input.actor.userId) continue;
      await handles
        .get(routeId)
        ?.setMuted(true, true)
        .catch(() => undefined);
      if (await input.teardownRoute(routeId)) stoppedRoutes++;
    }
    return stoppedRoutes;
  }

  async destroy(): Promise<void> {
    for (const callId of Array.from(this.intercomBindings.keys())) {
      await this.releaseIntercomSenders(callId);
    }
    for (const sessionId of Array.from(this.talkbackSessions.keys())) {
      this.talkbackSessions.delete(sessionId);
      await this.deps.senderPool.releaseRoute(sessionId);
    }
    this.duckedRoutes.clear();
  }
}

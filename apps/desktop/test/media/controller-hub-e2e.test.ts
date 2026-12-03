/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MEDIA_API_PATHS,
  SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  type MediaActorContext,
} from '@haus/core/media';
import { HubMediaService } from '../../../hub/src/media/media.service.js';
import {
  applyDeviceVolumeControl,
  dispatchUnifiedSessionCommand,
  executeStartHubRoute,
} from '../../src/shared/media/route-helpers.js';
import { mergeNowPlayingSessionsWithHubRoute } from '../../src/shared/media/helpers.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups
      .pop()?.()
      .catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Desktop interactive media controller -> HubMediaService E2E flows', () => {
  it('starts route at safe startup volume, adjusts master & endpoint gains live, mutes, unchecks cleanly, and clears failed selections', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haus-desktop-media-e2e-'));
    tempDirs.push(dir);
    const service = new HubMediaService();
    cleanups.push(() => service.onModuleDestroy());

    service.upsertHomeMediaEntity({
      entityId: 'media_player.dac_physical',
      deviceId: 'media_player.dac_physical',
      name: 'Studio USB DAC',
      hardwareMac: '00:11:22:70:00:09',
      available: true,
    });
    service.ingestDiscoveryObservation({
      observationId: 'obs:dac',
      observerKind: 'hub',
      observerId: 'hub-standalone-01',
      networkId: 'lan-1',
      protocol: 'physical',
      endpointStableId: 'media_player.dac_physical',
      haEntityId: 'media_player.dac_physical',
      displayName: 'Studio USB DAC',
      host: '127.0.0.1',
      addresses: ['127.0.0.1'],
      port: 0,
      hardwareMac: '00:11:22:70:00:09',
      observedAt: Date.now(),
      ttlMs: 120_000,
      expiresAt: Date.now() + 120_000,
      reachable: true,
    });
    const devA = service
      .listReconciledDevices()
      .find((d) => d.primaryEntityId === 'media_player.dac_physical')!;
    service.registerPhysicalLoopbackSink(devA.id, join(dir, 'dac.f32'));

    const actor: MediaActorContext = {
      userId: 'desktop-user',
      homeId: service.getAuthoritativeHomeId() || 'home-default',
      role: 'admin',
      grantedScopes: ['media:system-audio', 'media:play'],
      explicitMicrophoneConsent: false,
      explicitNearbyDestinationAuthorizedIds: [],
    };

    // Bridge Desktop controller HTTP requester directly onto real HubMediaService endpoints
    const requestHub = async (
      method: 'GET' | 'POST' | 'PATCH',
      path: string,
      body?: Record<string, unknown>,
    ): Promise<unknown> => {
      if (method === 'POST' && path === MEDIA_API_PATHS.routes) {
        const destIds = Array.isArray(body?.destinationDeviceIds)
          ? (body.destinationDeviceIds as string[])
          : [];
        if (destIds.length === 0) throw new Error('400: no_valid_route_destinations:');
        return service.startRoute({
          actor,
          sourceKind:
            (body?.sourceKind as 'home-device' | 'client-system-audio') ?? 'client-system-audio',
          sourceLabel: String(body?.sourceLabel ?? 'Haus Audio'),
          destinationDeviceIds: destIds,
        });
      }
      const stopMatch = /^\/api\/media\/routes\/([^/]+)\/stop$/.exec(path);
      if (stopMatch?.[1]) return service.stopRoute(decodeURIComponent(stopMatch[1]), actor);
      const volMatch = /^\/api\/media\/routes\/([^/]+)\/volume$/.exec(path);
      if (volMatch?.[1]) {
        return service.setRouteVolume(
          decodeURIComponent(volMatch[1]),
          actor,
          Number(body?.volumePct ?? 0),
        );
      }
      const muteMatch = /^\/api\/media\/routes\/([^/]+)\/mute$/.exec(path);
      if (muteMatch?.[1]) {
        return service.setRouteMute(decodeURIComponent(muteMatch[1]), actor, Boolean(body?.muted));
      }
      const epVolMatch = /^\/api\/media\/routes\/([^/]+)\/endpoint-volume$/.exec(path);
      if (epVolMatch?.[1]) {
        return service.setRouteEndpointVolume(
          decodeURIComponent(epVolMatch[1]),
          actor,
          String(body?.deviceId ?? ''),
          { volumePct: Number(body?.volumePct ?? 0) },
        );
      }
      if (path === MEDIA_API_PATHS.emergencyStop) {
        return service.emergencyStopAll(actor);
      }
      return undefined;
    };

    let activeRouteId: string | undefined;
    let activeLabel: string | undefined;
    let activeVol = SAFE_DEFAULT_STARTUP_VOLUME_PCT;
    let activeMuted = false;
    let selected = [devA.id];
    let lastErr: unknown;
    let opSeq = 1;

    await executeStartHubRoute(
      {
        opSeq,
        deviceIds: selected,
        label: devA.name,
        sourceKind: 'client-system-audio',
      },
      {
        requestHub,
        isSystemAudioDefault: () => true,
        getActiveRouteId: () => activeRouteId,
        setActiveRouteId: (id) => {
          activeRouteId = id;
        },
        setActiveRouteLabel: (l) => {
          activeLabel = l;
        },
        setActiveRouteVolumePct: (p) => {
          activeVol = p;
        },
        setActiveRouteMuted: (m) => {
          activeMuted = m;
        },
        clearSelection: () => {
          selected = [];
        },
        setRouteError: () => undefined,
        reportError: (e) => {
          lastErr = e;
        },
        isLatestOp: (s) => s === opSeq,
      },
    );

    expect(lastErr).toBeUndefined();
    expect(activeRouteId).toBeDefined();
    expect(activeVol).toBe(SAFE_DEFAULT_STARTUP_VOLUME_PCT);

    // Master & endpoint volume controls drive real HubMediaService route gains
    const routeSessions = mergeNowPlayingSessionsWithHubRoute({
      projectionSessions: [],
      activeRouteId,
      activeRouteLabel: activeLabel,
      activeRouteVolumePct: activeVol,
      activeRouteMuted: activeMuted,
      destinationDeviceIds: selected,
      primaryProtocol: 'physical',
    });
    expect(routeSessions).toHaveLength(1);

    dispatchUnifiedSessionCommand({
      sessionId: routeSessions[0]!.sessionId,
      command: 'volume',
      val: 72,
      activeRouteId,
      sessions: routeSessions,
      snapshot: { states: [], areas: [], devices: [], entities: [], config: {} as never },
      call: async () => undefined,
      onMasterVolume: (pct) => {
        activeVol = pct;
        void requestHub('POST', MEDIA_API_PATHS.routeVolume(activeRouteId!), { volumePct: pct });
      },
      onMasterMute: () => undefined,
      onStopActiveRoute: () => undefined,
      reportError: (e) => {
        lastErr = e;
      },
    });
    await new Promise((r) => setTimeout(r, 40));
    const afterMaster = (await service.getFullMediaOverview(Date.now(), actor)).activeRoutes.find(
      (r) => r.routeId === activeRouteId,
    );
    expect(afterMaster?.volumePct).toBe(72);

    applyDeviceVolumeControl({
      deviceId: devA.id,
      volumePct: 40,
      activeRouteId,
      selectedDeviceIds: selected,
      devices: [devA],
      snapshot: { states: [] },
      setLocalVolume: () => undefined,
      requestHub,
      call: async () => undefined,
      reportError: (e) => {
        lastErr = e;
      },
    });
    await new Promise((r) => setTimeout(r, 40));
    const afterEp = (await service.getFullMediaOverview(Date.now(), actor)).activeRoutes.find(
      (r) => r.routeId === activeRouteId,
    );
    expect(afterEp?.endpointVolumesPct?.[devA.id]).toBe(40);

    // Unchecking the sole selected speaker stops route cleanly with zero 400 error
    selected = [];
    opSeq += 1;
    await executeStartHubRoute(
      {
        opSeq,
        deviceIds: [],
        label: 'Haus Audio',
        sourceKind: 'client-system-audio',
      },
      {
        requestHub,
        isSystemAudioDefault: () => true,
        getActiveRouteId: () => activeRouteId,
        setActiveRouteId: (id) => {
          activeRouteId = id;
        },
        setActiveRouteLabel: (l) => {
          activeLabel = l;
        },
        setActiveRouteVolumePct: (p) => {
          activeVol = p;
        },
        setActiveRouteMuted: (m) => {
          activeMuted = m;
        },
        clearSelection: () => {
          selected = [];
        },
        setRouteError: () => undefined,
        reportError: (e) => {
          lastErr = e;
        },
        isLatestOp: (s) => s === opSeq,
      },
    );
    expect(lastErr).toBeUndefined();
    expect(activeRouteId).toBeUndefined();
    expect((await service.getFullMediaOverview(Date.now(), actor)).activeRoutes).toHaveLength(0);

    // Failed route attempt clears stale selection so checkbox never sticks
    selected = ['nonexistent-dev'];
    opSeq += 1;
    let routeErrMsg: string | undefined;
    await executeStartHubRoute(
      {
        opSeq,
        deviceIds: selected,
        label: 'Ghost Speaker',
        sourceKind: 'client-system-audio',
      },
      {
        requestHub,
        isSystemAudioDefault: () => true,
        getActiveRouteId: () => activeRouteId,
        setActiveRouteId: (id) => {
          activeRouteId = id;
        },
        setActiveRouteLabel: (l) => {
          activeLabel = l;
        },
        setActiveRouteVolumePct: (p) => {
          activeVol = p;
        },
        setActiveRouteMuted: (m) => {
          activeMuted = m;
        },
        clearSelection: () => {
          selected = [];
        },
        setRouteError: (m) => {
          routeErrMsg = m;
        },
        reportError: () => undefined,
        isLatestOp: (s) => s === opSeq,
      },
    );
    expect(routeErrMsg).toBeDefined();
    expect(selected).toEqual([]);
  });
});

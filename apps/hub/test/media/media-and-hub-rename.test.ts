/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { HausDevice } from '@haus/core';
import { onClusterHubRenamed } from '../../src/cluster/nodes.js';
import {
  mapLanAdvertisementToMediaObservation,
  resolveLanAdvertiseHost,
} from '../../src/media/media-discovery.js';
import { mapHomeDeviceToMediaEntity } from '../../src/media/media-sync.js';
import { HubMediaService } from '../../src/media/media.service.js';
import {
  createLiveClusterNode,
  pairAndJoinPeer,
  type LiveTestClusterNode,
} from '../cluster-coordination/harness.js';

describe('@haus/hub — HubMediaService, Autonomous Playback, Camera Talkback & Self/Peer Hub Renaming', () => {
  const nodes: LiveTestClusterNode[] = [];
  const services: HubMediaService[] = [];

  afterEach(async () => {
    for (const svc of services.splice(0)) {
      await svc.onModuleDestroy().catch(() => undefined);
    }
    for (const node of nodes.splice(0)) {
      await node.close();
    }
  });

  it('renames local coordinator Hub (selfHubId) and peer Hubs via PATCH /api/cluster/nodes/:id without changing hubId and notifies media receivers', async () => {
    const coord = await createLiveClusterNode({ hubId: 'hub-narnia-01', role: 'coordinator' });
    const peer = await createLiveClusterNode({ hubId: 'hub-study-02', role: 'node' });
    nodes.push(coord, peer);
    await pairAndJoinPeer({ coordinator: coord, secondary: peer });

    const renameEvents: Array<[string, string]> = [];
    const unsub = onClusterHubRenamed((id, name) => renameEvents.push([id, name]));

    try {
      const mediaSvc = new HubMediaService(coord.authService);
      services.push(mediaSvc);
      await mediaSvc.onModuleInit();

      // Rename selfHubId via HTTP PATCH /api/cluster/nodes/:id
      const selfRes = await fetch(`${coord.url}/api/cluster/nodes/${coord.hubId}`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${coord.apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Narnia Master Hub' }),
      });
      expect(selfRes.status).toBe(200);
      const selfBody = (await selfRes.json()) as { id: string; name: string };
      expect(selfBody.id).toBe('hub-narnia-01');
      expect(selfBody.name).toBe('Narnia Master Hub');
      expect(coord.authService.getIdentitySummary().name).toBe('Narnia Master Hub');

      // Media receiver & Intercom endpoint reflect the new name immediately while keeping hubId intact!
      const overview = await mediaSvc.getFullMediaOverview();
      expect(overview.receiver?.friendlyName).toBe('Narnia Master Hub');
      expect(overview.receiver?.hubId).toBe('hub-narnia-01');
      expect(
        overview.intercomEndpoints.find((ep) => ep.id === 'hub:hub-narnia-01')?.name,
      ).toBe('Narnia Master Hub');
      expect(renameEvents).toContainEqual(['hub-narnia-01', 'Narnia Master Hub']);

      // Rename peer Hub via coordinator
      const peerRes = await fetch(`${coord.url}/api/cluster/nodes/${peer.hubId}`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${coord.apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Upstairs Audio Node' }),
      });
      expect(peerRes.status).toBe(200);

      // Duplicate name across two Hubs in the same home must reject with 409 Conflict!
      const dupRes = await fetch(`${coord.url}/api/cluster/nodes/${peer.hubId}`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${coord.apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Narnia Master Hub' }),
      });
      expect(dupRes.status).toBe(409);
    } finally {
      unsub();
    }
  });

  it('orchestrates leased routes, Scenario 9 autonomous disconnect survival, Intercom emergency stop, and Camera Talkback speaker routing', async () => {
    const svc = new HubMediaService();
    services.push(svc);
    await svc.onModuleInit();

    svc.upsertHomeMediaEntity({
      entityId: 'media_player.living_amp',
      deviceId: 'dev-amp',
      name: 'Living Room Amp',
      roomId: 'living',
      roomName: 'Living Room',
      available: true,
    });
    svc.upsertHomeMediaEntity({
      entityId: 'camera.front_door',
      deviceId: 'dev-cam',
      name: 'Front Door Camera',
      roomId: 'porch',
      roomName: 'Porch',
      available: true,
      isCamera: true,
      supportsTalkback: false,
    });

    const devices = svc.listReconciledDevices();
    const amp = devices.find((d) => d.name === 'Living Room Amp')!;
    expect(amp).toBeDefined();

    const adminActor = {
      userId: 'admin-1',
      homeId: 'home-default',
      role: 'admin' as const,
      grantedScopes: [],
      explicitMicrophoneConsent: true,
    };

    // Start home-device route and verify Scenario 9 survival when controller disconnects
    const route = await svc.startRoute({
      actor: adminActor,
      sourceKind: 'home-device',
      sourceLabel: 'Turntable FLAC',
      destinationDeviceIds: [amp.id],
    });
    expect(route.lease.generation).toBeGreaterThanOrEqual(1);

    const survived = svc.handleControllerDisconnected(route.routeId);
    expect(survived).toBeDefined();
    expect(survived?.controllerConnected).toBe(false);
    expect(survived?.executionPlan.scenario).toBe('9-autonomous-after-controller-disconnect');

    expect(await svc.stopRoute(route.routeId)).toBe(true);

    // Camera without native talkback routed to nearby Haus Hub speaker without opening camera mic
    const talkRoute = svc.resolveCameraTalkback({
      actor: adminActor,
      cameraEntityId: 'camera.front_door',
      cameraSupportsNativeTalkback: false,
      destinationConfig: {
        cameraEntityId: 'camera.front_door',
        mode: 'haus-hub',
        targetHubId: 'hub-standalone-01',
        cameraMicAuthorized: false,
        speakerVolumePct: 65,
      },
      requestCameraMicrophoneListen: false,
    });
    expect(talkRoute.valid).toBe(true);
    expect(talkRoute.externalHubIds).toEqual(['hub-standalone-01']);
    expect(talkRoute.cameraMicrophoneAllowed).toBe(false);

    // Intercom announce + emergency stop
    const call = svc.startIntercom({
      actor: adminActor,
      sourceEndpointId: 'client:mobile',
      destinationIds: ['hub:hub-standalone-01'],
      mode: 'announce',
    });
    expect(call.state).toBe('speaking');
    expect(svc.emergencyStopIntercom()).toBe(1);
  });

  it('reconciles Kitsune HA media devices by endpoint hausId and dashed/dashless Cast UUIDs', () => {
    const svc = new HubMediaService();
    services.push(svc);

    const hausAddress =
      'media::default:ha-01m7ebc40jqyad75hz468h2kze-88b573f3591822b52a667515be144cd4:media-player-narnia-google';
    const homeDevice: HausDevice = {
      id: 'ha:01M7EBC40JQYAD75HZ468H2KZE:88b573f3591822b52a667515be144cd4',
      name: 'Narnia Google',
      category: 'media',
      availability: 'online',
      manufacturer: 'Google Inc.',
      model: 'Google Home Mini',
      roomId: 'narnia',
      source: { instanceId: 'ha:01M7EBC40JQYAD75HZ468H2KZE', externalId: '88b573f3591822b52a667515be144cd4' },
      connectivity: { protocol: 'virtual' },
      endpoints: [
        {
          id: 'media_player.narnia_google',
          name: '',
          category: 'media',
          address: hausAddress,
          capabilities: [{ id: 'media_playback', kind: 'action', readable: true, operations: ['play', 'pause'] }],
          readings: {},
          sourceRefs: [
            {
              protocol: 'vendor',
              externalId: '65b8f2f3-fd09-a903-bcc3-509fb9c6fdb2',
              domain: 'ha_entity',
              entityId: 'media_player.narnia_google',
              metadata: { platform: 'cast', entityDomain: 'media_player' },
            } as never,
          ],
        },
      ],
    };

    const mapped = mapHomeDeviceToMediaEntity(homeDevice, {});
    expect(mapped?.entity.hausId).toBe(hausAddress);
    expect(mapped?.entity.castUuid).toBe('65b8f2f3-fd09-a903-bcc3-509fb9c6fdb2');
    svc.upsertHomeMediaEntity(mapped!.entity, mapped!.haProjection);

    const obs = mapLanAdvertisementToMediaObservation(
      {
        protocol: 'zeroconf',
        name: 'Google-Home-Mini-65b8f2f3fd09a903bcc3509fb9c6fdb2',
        host: '192.168.4.88',
        addresses: ['192.168.4.88'],
        port: 8009,
        details: {
          serviceType: '_googlecast._tcp.local.',
          id: '65b8f2f3fd09a903bcc3509fb9c6fdb2',
          fn: 'Narnia Google',
          md: 'Google Home Mini',
        },
      },
      'hub-pi',
    );
    expect(obs?.protocol).toBe('cast');
    expect(obs?.castUuid).toBe('65b8f2f3fd09a903bcc3509fb9c6fdb2');
    svc.ingestDiscoveryObservation(obs!);

    const reconciled = svc.listReconciledDevices();
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]!.id).toBe(hausAddress);
    expect(reconciled[0]!.preferredProtocol).toBe('cast');
    expect(reconciled[0]!.endpoints[0]?.addresses).toEqual(['192.168.4.88']);
    expect(reconciled[0]!.endpoints[0]?.port).toBe(8009);
    expect(resolveLanAdvertiseHost('192.168.4.88')).not.toBe('0.0.0.0');
  });
});

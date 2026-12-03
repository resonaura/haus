/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { handleExternalTalkbackRedirect } from '../../src/camera/control/talkback-redirect.js';
import type { IPreferencesService } from '../../src/preferences/preferences.controller.js';
import { HubMediaService } from '../../src/media/media.service.js';
import { ClusterLeaseService } from '../../src/cluster/coordination/leases.js';
import type { StandaloneHomeService } from '../../src/home/home.service.js';
import type { CommissioningService } from '../../src/commissioning/service.js';

describe('Hub Media Inventory Sync, Cluster Failover & Camera Talkback Redirection', () => {
  it('syncs home devices + commissioning discoveries and honors ClusterLeaseService stopLocal/startLocal failover', async () => {
    let deviceListener: (() => void) | undefined;
    const mockHome = {
      listEndpointStates: () => ({
        'media_player.narnia_speaker': { state: 'playing', media_title: 'Test Track', volume_level: 0.4 },
      }),
      listDevices: () => [
        {
          id: 'media_player.narnia_speaker',
          name: 'Narnia Studio',
          category: 'media_player',
          availability: 'online',
          source: { instanceId: 'ha', externalId: 'media_player.narnia_speaker' },
          connectivity: { protocol: 'lan' },
          endpoints: [],
        },
      ],
      subscribeDevices: (fn: () => void) => {
        deviceListener = fn;
        return () => {
          deviceListener = undefined;
        };
      },
    } as unknown as StandaloneHomeService;

    const mockCommissioning = {
      listDiscoveries: () => [
        {
          id: 'disc-airplay-1',
          domain: '_airplay._tcp',
          name: 'Narnia Amp',
          protocol: 'zeroconf',
          secondaryProtocols: [],
          status: 'discovered',
          authenticated: false,
          addresses: ['192.168.10.42'],
          port: 7000,
          durableIdentities: [{ kind: 'mac', value: 'aa:bb:cc:dd:ee:ff' }],
          details: {},
          discoveredAt: Date.now(),
          updatedAt: Date.now(),
        },
      ],
    } as unknown as CommissioningService;

    const clusterLeases = new ClusterLeaseService();
    const service = new HubMediaService(
      undefined,
      undefined,
      undefined,
      mockHome,
      mockCommissioning,
      clusterLeases,
    );

    await service.onModuleInit();
    const overview = await service.getFullMediaOverview();
    expect(overview.devices.some((d) => d.name === 'Narnia Studio')).toBe(true);
    expect(overview.devices.some((d) => d.name === 'Narnia Amp')).toBe(true);
    expect(overview.nowPlaying[0]?.title).toBe('Test Track');
    expect(deviceListener).toBeDefined();

    const ctrl = clusterLeases.getController('media:receiver:hub-standalone-01');
    expect(ctrl).toBeDefined();
    expect(ctrl?.getLocalStatus()).toBe('running');
    await ctrl!.stopLocal('failover_standby');
    expect(ctrl?.getLocalStatus()).toBe('stopped');
    await ctrl!.startLocal();
    expect(ctrl?.getLocalStatus()).toBe('running');

    await service.onModuleDestroy();
  });

  it('redirects camera talkback stream to external Hub/speaker route cleanly without touching camera mic', async () => {
    const prefs: IPreferencesService = {
      get: vi.fn().mockResolvedValue({
        value: {
          cameraTalkbackTargets: {
            'camera.front_door': {
              cameraEntityId: 'camera.front_door',
              mode: 'media-endpoint',
              targetDeviceId: 'media_player.hallway',
              cameraMicAuthorized: false,
              speakerVolumePct: 80,
            },
          },
        },
      }),
      update: vi.fn(),
    } as unknown as IPreferencesService;

    const req = new EventEmitter() as IncomingMessage;
    req.headers = { 'x-haus-client': '1', 'content-type': 'audio/webm' };
    const writtenHeaders: Record<string, unknown> = {};
    const res = new EventEmitter() as ServerResponse;
    res.writeHead = ((_code: number, hdrs: Record<string, unknown>) => {
      Object.assign(writtenHeaders, hdrs);
      return res;
    }) as ServerResponse['writeHead'];
    res.flushHeaders = vi.fn();
    res.end = vi.fn(() => {
      (res as unknown as { destroyed: boolean }).destroyed = true;
      return res;
    }) as unknown as ServerResponse['end'];

    const busySet = new Set<string>();
    const pending = handleExternalTalkbackRedirect({
      cameraId: 'camera.front_door',
      req,
      res,
      busySet,
      preferences: prefs,
    });

    await new Promise((r) => setTimeout(r, 20));
    req.emit('data', Buffer.from([1, 2, 3, 4]));
    req.emit('end');
    expect(await pending).toBe(true);
    expect(writtenHeaders['X-Haus-Talkback-Destinations']).toBe('media_player.hallway');
    expect(busySet.size).toBe(0);
  });
});

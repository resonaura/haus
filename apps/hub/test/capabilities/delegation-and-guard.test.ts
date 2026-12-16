/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it, vi } from 'vitest';
import { HttpException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ModuleRef } from '@nestjs/core';
import { CapabilityGuard } from '../../src/capabilities/guard.js';
import { HubCapabilitiesService } from '../../src/manifest/service.js';
import { CLUSTER_SERVICE, type IClusterService } from '../../src/cluster/cluster.controller.js';
import { DefaultClusterService } from '../../src/cluster/cluster.service.js';

describe('HubCapabilitiesService cluster delegation & CapabilityGuard fail-closed (§17)', () => {
  it('wires online enabled peers from real DefaultClusterService.status().nodes into delegated capabilities', async () => {
    const cluster: DefaultClusterService = new DefaultClusterService();
    const peerAir = await cluster.add({
      url: 'http://192.168.5.10:8790',
      name: 'Air NVR',
      roles: ['stream', 'storage'],
      nodeId: 'air-1',
    });
    peerAir.online = true;
    const peerOffline = await cluster.add({
      url: 'http://192.168.5.11:8790',
      name: 'Offline Bridge',
      roles: ['bridge'],
      nodeId: 'offline-peer',
    });
    const liveOffline = cluster.status().nodes.find((n) => n.id === peerOffline.id);
    if (liveOffline) liveOffline.online = false;
    const peerDisabled = await cluster.add({
      url: 'http://192.168.5.12:8790',
      name: 'Disabled Radio',
      roles: ['radio'],
      nodeId: 'disabled-peer',
    });
    await cluster.update(peerDisabled.id, { enabled: false });

    const clusterIface: IClusterService = cluster;
    const modules = Object.assign(Object.create(ModuleRef.prototype) as ModuleRef, {
      get: (token: unknown) => (token === CLUSTER_SERVICE ? clusterIface : undefined),
    });
    const svc = new HubCapabilitiesService(modules, undefined, {
      productModel: 'nano',
      hardware: {
        platform: 'mcu',
        radios: ['wifi'],
        psramMiB: 0,
      },
      refreshMs: 0,
    });
    const manifest = svc.manifest();
    const camLive = manifest.capabilities.find((c) => c.id === 'camera.live');
    expect(camLive?.state).toBe('delegated');
    expect(camLive?.provider).toEqual({ kind: 'cluster', id: peerAir.id });
    const camNvr = manifest.capabilities.find((c) => c.id === 'camera.nvr');
    expect(camNvr?.state).toBe('delegated');
    expect(camNvr?.provider).toEqual({ kind: 'cluster', id: peerAir.id });
    // Offline or disabled peers must NOT be advertised as delegated.
    const kitsuneFull = manifest.capabilities.find((c) => c.id === 'integration.kitsune.full');
    expect(kitsuneFull?.state).not.toBe('delegated');
    const zigbee = manifest.capabilities.find((c) => c.id === 'protocol.zigbee');
    expect(zigbee?.state).not.toBe('delegated');
  });

  it('fails closed (503) in production when CapabilityGuard has no mounted capability source', () => {
    const reflector = new Reflector();
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue(['camera.live']);
    const guard = new CapabilityGuard(reflector, undefined);
    const noop = () => ({});
    const ctx: ExecutionContext = {
      getClass: () => Object as never,
      getHandler: () => noop,
      getArgs: () => [] as never,
      getArgByIndex: () => undefined as never,
      switchToRpc: () => ({ getData: () => undefined as never, getContext: () => undefined as never }),
      switchToHttp: () => ({
        getRequest: () => undefined as never,
        getResponse: () => undefined as never,
        getNext: () => undefined as never,
      }),
      switchToWs: () => ({
        getData: () => undefined as never,
        getClient: () => undefined as never,
        getPattern: () => '',
      }),
      getType: () => 'http' as never,
    };

    // Under VITEST test env, isolated unit test bypass still works:
    expect(guard.canActivate(ctx)).toBe(true);

    // Outside test env (production misconfiguration), guard fails closed with 503!
    vi.stubEnv('VITEST', '');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect(() => guard.canActivate(ctx)).toThrow(HttpException);
      try {
        guard.canActivate(ctx);
      } catch (err) {
        expect((err as HttpException).getStatus()).toBe(503);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

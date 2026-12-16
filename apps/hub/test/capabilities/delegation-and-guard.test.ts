/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it, vi } from 'vitest';
import { HttpException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ModuleRef } from '@nestjs/core';
import { CapabilityGuard } from '../../src/capabilities/guard.js';
import { HubCapabilitiesService } from '../../src/manifest/service.js';
import { CLUSTER_SERVICE } from '../../src/cluster/cluster.controller.js';

describe('HubCapabilitiesService cluster delegation & CapabilityGuard fail-closed (§17)', () => {
  it('wires authenticated healthy cluster peers into delegated capability manifest entries', () => {
    const fakeCluster = {
      listNodes: () => [
        { nodeId: 'air-1', status: 'online', isLocal: false, capabilities: ['camera.live', 'camera.nvr'] },
        { nodeId: 'offline-peer', status: 'offline', isLocal: false, capabilities: ['camera.ai'] },
      ],
    };
    const modules = Object.assign(Object.create(ModuleRef.prototype) as ModuleRef, {
      get: (token: unknown) => (token === CLUSTER_SERVICE ? fakeCluster : undefined),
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
    expect(camLive?.provider).toEqual({ kind: 'cluster', id: 'air-1' });
    // Offline peer must NOT be advertised as delegated!
    const camAi = manifest.capabilities.find((c) => c.id === 'camera.ai');
    expect(camAi?.state).not.toBe('delegated');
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

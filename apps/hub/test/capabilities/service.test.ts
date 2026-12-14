/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Controller, Get, Global, Module, UseGuards, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { capabilityEntry } from '@haus/core/capabilities';
import { CapabilitiesModule } from '../../src/capabilities/module.js';
import { CapabilityGuard, RequireCapability } from '../../src/capabilities/guard.js';
import { HubCapabilitiesService } from '../../src/capabilities/service.js';
import { HAUS_MATTER_SERVICE } from '../../src/matter/tokens.js';
import { CommissioningService } from '../../src/commissioning/service.js';
import { LanDiscoveryService } from '../../src/commissioning/lan/scanner.js';
import { LIVE_SERVICE } from '../../src/live/tokens.js';
import { detectHubHardware } from '../../src/capabilities/hardware.js';

const matter = { isConfigured: true, isRunning: false };
const live = { publish: vi.fn() };

@Global()
@Module({
  providers: [
    { provide: HAUS_MATTER_SERVICE, useValue: matter },
    { provide: LIVE_SERVICE, useValue: live },
    // Matter control requires commissioning, which requires discovery.
    { provide: LanDiscoveryService, useValue: {} },
    { provide: CommissioningService, useValue: {} },
  ],
  exports: [HAUS_MATTER_SERVICE, LIVE_SERVICE, LanDiscoveryService, CommissioningService],
})
class FakeDomainModule {}

@Controller('probe')
@UseGuards(CapabilityGuard)
class ProbeController {
  @Get('core')
  @RequireCapability('hub.core')
  core() {
    return { ok: true };
  }

  @Get('camera')
  @RequireCapability('camera.live')
  camera() {
    return { ok: true };
  }
}

describe('Hub capability manifest service (Phase 78 §49–§50)', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
    live.publish.mockReset();
    matter.isRunning = false;
  });

  async function start(): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeDomainModule,
        CapabilitiesModule.forRoot({
          hardware: { platform: 'mcu', radios: ['wifi'], psramMiB: 0 },
          productModel: 'nano',
          refreshMs: 0,
        }),
      ],
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    return app;
  }

  it('reports only mounted, configured and hardware-backed capabilities', async () => {
    const service = (await start()).get(HubCapabilitiesService);
    const manifest = service.manifest();
    expect(manifest.hub.productModel).toBe('nano');
    expect(capabilityEntry(manifest, 'hub.core')?.state).toBe('available');
    expect(capabilityEntry(manifest, 'radio.wifi')?.state).toBe('available');
    expect(capabilityEntry(manifest, 'radio.bluetooth')?.state).toBe('hardware-missing');
    expect(capabilityEntry(manifest, 'home.rooms')?.state).toBe('not-compiled');
    expect(capabilityEntry(manifest, 'camera.live')?.state).toBe('unsupported');
    expect(capabilityEntry(manifest, 'protocol.matter.controller')).toMatchObject({
      state: 'unavailable',
      reason: 'matter-server-offline',
    });
  });

  it('announces a changed revision on the live channel and stays quiet otherwise', async () => {
    const service = (await start()).get(HubCapabilitiesService);
    const before = service.manifest().revision;
    expect(service.refresh().revision).toBe(before);
    expect(live.publish).not.toHaveBeenCalled();
    matter.isRunning = true;
    const after = service.refresh();
    expect(after.revision).not.toBe(before);
    expect(capabilityEntry(after, 'protocol.matter.controller')?.state).toBe('available');
    expect(live.publish).toHaveBeenCalledWith('capabilities');
  });

  it('refuses requests for capabilities this Hub cannot serve with a typed 409', async () => {
    const started = await start();
    const base = `http://127.0.0.1:${(started.getHttpServer().address() as AddressInfo).port}`;
    expect((await fetch(`${base}/probe/core`)).status).toBe(200);
    const refused = await fetch(`${base}/probe/camera`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      error: 'capability_unavailable',
      missing: ['camera.live'],
    });
  });
});

describe('Hub hardware detection', () => {
  const fs = (entries: Record<string, string[]>, present: string[] = []) => ({
    exists: (path: string) => path in entries || present.includes(path),
    list: (path: string) => entries[path] ?? [],
  });

  it('honours an explicit radio list, including an empty one', () => {
    expect(detectHubHardware({ HAUS_HUB_RADIOS: 'thread, wifi,bogus' }, 'linux').radios).toEqual([
      'wifi',
      'thread',
    ]);
    expect(detectHubHardware({ HAUS_HUB_RADIOS: '' }, 'darwin').radios).toEqual([]);
  });

  it('reads Linux sysfs for Wi-Fi and Bluetooth and never assumes 802.15.4 radios', () => {
    const linux = fs(
      { '/sys/class/net': ['eth0', 'wlan0'], '/sys/class/bluetooth': ['hci0'] },
      ['/sys/class/net/wlan0/wireless'],
    );
    expect(detectHubHardware({}, 'linux', linux)).toEqual({
      platform: 'os',
      radios: ['wifi', 'bluetooth'],
      mediaCapable: true,
    });
    const wired = fs({ '/sys/class/net': ['eth0'] });
    expect(detectHubHardware({ HAUS_HUB_MEDIA: '0' }, 'linux', wired)).toEqual({
      platform: 'os',
      radios: [],
      mediaCapable: false,
    });
  });
});

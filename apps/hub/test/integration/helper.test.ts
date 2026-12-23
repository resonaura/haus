/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Journey E10: two clients offer to help a real Hub in this process with its search for devices.
 * The helper of the app runs as on a phone, over HTTP and the live channel. Only what the
 * phone hears is a stand-in, and the hub itself hears nothing: the test is not about the devices
 * around the machine that it runs on.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { AssistHelper, type AssistDevice } from '../../../../packages/client/src/assist/index.js';
import type { DiscoveredCandidate } from '@haus/core';
import type { AssistConditions, AssistStatus, ListenReport, Sighting } from '@haus/core/assist';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MobileHome } from '../../../mobile/src/home/contract.js';
import type { HubAuthService } from '../../src/auth/service.js';
import { HUB_AUTH_SERVICE } from '../../src/auth/tokens.js';
import { LanProtocolProbe } from '../../src/commissioning/lan/probe.js';
import { HomeKitControllerService } from '../../src/homekit/service.js';
import { createNestApp } from '../../src/nest.js';
import { Phone } from './support/phone.js';

const FIT: AssistConditions = { network: 'lan', charging: false, level: 0.8, saver: false };
const bridge = (name: string, address: string): Sighting => ({
  serviceType: '_hue._tcp',
  name,
  addresses: [address],
  port: 443,
  text: {},
});

/** What a device hears, under the control of a test. */
class Ears implements AssistDevice {
  readonly surface = 'phone';
  state = FIT;
  heard: readonly Sighting[] = [];
  asked = 0;
  hold?: Promise<void>;
  private changed?: () => void;
  conditions = () => this.state;
  watch = (changed: () => void) => {
    this.changed = changed;
    return () => (this.changed = undefined);
  };
  become(state: Partial<AssistConditions>): void {
    this.state = { ...this.state, ...state };
    this.changed?.();
  }
  listen = async (): Promise<ListenReport> => {
    this.asked += 1;
    await this.hold;
    return { sightings: this.heard, covered: ['_hue._tcp'] };
  };
}

describe('clients that help a hub', () => {
  const ears = new Ears();
  const phone = new Phone(ears);
  let directory: string;
  let app: INestApplication;
  let origin: string;
  let home: MobileHome;

  const as =
    (token: string) =>
    async (path: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> => {
      const response = await fetch(`${origin}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      const body: unknown = await response.json();
      if (!response.ok) throw Object.assign(new Error(JSON.stringify(body)), response);
      return body;
    };
  const admin = as('admin-token');
  const status = async () => (await admin('/api/assist')) as AssistStatus;
  const search = async () =>
    (await admin('/api/commissioning/discoveries/scan', {
      method: 'POST',
      body: { timeoutMs: 300 },
    })) as { readonly discoveries: readonly DiscoveredCandidate[] };
  const names = (found: { readonly discoveries: readonly DiscoveredCandidate[] }) =>
    found.discoveries.map(({ name }) => name);
  const helper = () => {
    if (!home.assist) throw new Error('the phone has no helper');
    return home.assist;
  };

  beforeAll(async () => {
    vi.spyOn(LanProtocolProbe.prototype, 'startListeners').mockResolvedValue();
    vi.spyOn(LanProtocolProbe.prototype, 'scan').mockResolvedValue([]);
    vi.spyOn(HomeKitControllerService.prototype, 'discoverAccessories').mockResolvedValue([]);
    directory = mkdtempSync(join(tmpdir(), 'haus-assist-'));
    app = await createNestApp({
      dataDirectory: directory,
      env: { ...process.env, HAUS_MQTT_PORT: '0' },
    });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

    const manager = phone.manager();
    await manager.pairWithHub(origin);
    home = phone.open(manager);
    await home.open();
    home.setActive(true);
    const auth = app.get<HubAuthService>(HUB_AUTH_SERVICE);
    auth.registerToken('admin-token', { clientId: 'desk', clientName: 'Desk' });
    auth.registerToken('tablet-token', {
      clientId: 'tablet',
      clientName: 'Tablet',
      clientRole: 'member',
    });
    auth.registerToken('guest-token', { clientId: 'guest', clientRole: 'guest' });
  }, 60_000);

  afterAll(async () => {
    home?.close();
    await app?.close();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  }, 60_000);

  it('asks nobody until the person and an administrator both agreed', async () => {
    await vi.waitFor(() => expect(helper().getSnapshot().supported).toBe(true));
    expect(helper().getSnapshot()).toMatchObject({ enabled: false, doing: 'nothing' });
    await helper().setEnabled(true);
    expect(helper().getSnapshot()).toMatchObject({ enabled: true, paused: 'not_allowed' });
    expect(names(await search())).toEqual([]);
    expect(ears.asked).toBe(0);

    await expect(
      as('tablet-token')('/api/assist', { method: 'PATCH', body: { allowed: true } }),
    ).rejects.toThrow('administrator_required');
    await expect(as('guest-token')('/api/assist')).rejects.toThrow('assist_not_allowed');
    await admin('/api/assist', { method: 'PATCH', body: { allowed: true } });
    // The hub tells its clients, and the phone offers its help by itself.
    await vi.waitFor(() => expect(helper().getSnapshot().doing).toBe('waiting'));
    expect((await status()).helpers).toMatchObject([
      { name: 'Haus Mobile', surface: 'phone', tasks: ['discovery.lan'], working: false, done: 0 },
    ]);
  });

  it('finds a device that only the phone hears, and says who reported it', async () => {
    ears.heard = [bridge('Hue Bridge', '192.168.77.20')];
    const found = await search();
    expect(ears.asked).toBe(1);
    expect(found.discoveries).toMatchObject([
      {
        name: 'Hue Bridge',
        domain: 'hue',
        addresses: ['192.168.77.20'],
        reportedBy: phone.credentials?.clientId,
        authenticated: false,
      },
    ]);
    expect((await status()).recent[0]).toMatchObject({
      task: 'discovery.lan',
      outcome: 'done',
      helper: 'Haus Mobile',
      count: 1,
    });
  });

  it('gives the work to a second helper when the first goes silent, and drops the late answer', async () => {
    const other = new Ears();
    other.heard = [bridge('Second Bridge', '192.168.77.21')];
    const tablet = new AssistHelper({
      api: as('tablet-token'),
      device: other,
      consent: { read: async () => true, write: async () => undefined },
    });
    let release = () => {};
    ears.hold = new Promise((resolve) => (release = resolve));
    ears.heard = [bridge('Late Bridge', '192.168.77.22')];
    const asked = ears.asked;
    const searching = search();
    await vi.waitFor(() => expect(ears.asked).toBe(asked + 1));
    phone.loseNetwork();
    tablet.setActive(true);
    // The tablet has no live channel in this test, so it is told here what the hub announces.
    await vi.waitFor(() => expect(tablet.getSnapshot().doing).toBe('waiting'));
    const told = setInterval(() => tablet.receive('assist'), 100);
    try {
      expect(names(await searching)).toContain('Second Bridge');
    } finally {
      clearInterval(told);
    }
    expect((await status()).recent[0]).toMatchObject({ outcome: 'done', helper: 'Tablet' });

    phone.reachable = true;
    release();
    await vi.waitFor(() => expect(helper().getSnapshot().doing).not.toBe('working'), 5_000);
    ears.hold = undefined;
    ears.heard = [];
    tablet.setActive(false);
    await vi.waitFor(async () =>
      expect((await status()).helpers.map(({ name }) => name)).not.toContain('Tablet'),
    );
    expect(names(await search())).not.toContain('Late Bridge');
    tablet.dispose();
  }, 30_000);

  it('does not take what it did not ask for, and does not ask that client again', async () => {
    const tablet = as('tablet-token');
    const offer = { schema: 1, surface: 'tablet', tasks: ['discovery.lan'], conditions: FIT };
    await helper().setEnabled(false);
    await tablet('/api/assist/offer', { method: 'POST', body: offer });
    const searching = search();
    let job: { readonly jobId: string; readonly fence: number } | undefined;
    await vi.waitFor(async () => {
      const claimed = (await tablet('/api/assist/jobs/claim', { method: 'POST' })) as {
        readonly job?: { readonly jobId: string; readonly fence: number };
      };
      expect(claimed.job).toBeDefined();
      job = claimed.job;
    });
    const output = {
      covered: ['_hue._tcp'],
      sightings: [bridge('The hub itself', '127.0.0.1')],
    };
    const send = () =>
      tablet(`/api/assist/jobs/${job?.jobId}/output`, {
        method: 'POST',
        body: { fence: job?.fence, output },
      });
    expect(await send()).toEqual({ refused: 'output_invalid' });
    expect(names(await searching)).not.toContain('The hub itself');
    expect(await send()).toEqual({ refused: 'job_unknown' });
    expect(await tablet('/api/assist/offer', { method: 'POST', body: offer })).toEqual({
      refused: 'not_allowed',
    });
    await helper().setEnabled(true);
  }, 20_000);

  it('rests when the phone leaves the network, runs low or goes into a pocket', async () => {
    await vi.waitFor(() => expect(helper().getSnapshot().doing).toBe('waiting'), 5_000);
    const asked = ears.asked;
    ears.become({ network: 'other' });
    await vi.waitFor(() =>
      expect(helper().getSnapshot()).toMatchObject({
        doing: 'nothing',
        paused: 'network_unsuitable',
      }),
    );
    ears.become({ network: 'lan', level: 0.1 });
    await vi.waitFor(() => expect(helper().getSnapshot().paused).toBe('power_low'));
    await search();
    ears.become({ level: 0.8 });
    await vi.waitFor(() => expect(helper().getSnapshot().doing).toBe('waiting'));
    home.setActive(false);
    await vi.waitFor(async () => expect((await status()).helpers).toEqual([]));
    await search();
    expect(ears.asked).toBe(asked);
    home.setActive(true);
    await vi.waitFor(() => expect(helper().getSnapshot().doing).toBe('waiting'), 5_000);
  }, 20_000);

  it('goes on alone when an administrator stops it, and after the client is signed out', async () => {
    await helper().setAllowed(false);
    expect((await status()).helpers).toEqual([]);
    const asked = ears.asked;
    const started = Date.now();
    await search();
    expect(ears.asked).toBe(asked);
    // Without a helper the search takes no longer than the hub's own.
    expect(Date.now() - started).toBeLessThan(1_500);

    await helper().setAllowed(true);
    await vi.waitFor(async () => expect((await status()).helpers).toHaveLength(1));
    // One device can be stopped alone, and does not come back by itself.
    await helper().remove(phone.credentials?.clientId ?? '');
    expect(helper().getSnapshot()).toMatchObject({ enabled: true, paused: 'not_allowed' });
    expect(await status()).toMatchObject({ allowed: true, helpers: [], stopped: 1 });
    await helper().setAllowed(true);
    expect(await status()).toMatchObject({ helpers: [{ name: 'Haus Mobile' }], stopped: 0 });
    await home.signOut();
    await vi.waitFor(async () => expect((await status()).helpers).toEqual([]));
    expect([...phone.stored.keys()]).toEqual([]);
  }, 20_000);
});

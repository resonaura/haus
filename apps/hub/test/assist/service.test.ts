/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createSocket, type Socket } from 'node:dgram';
import type { AddressInfo } from 'node:net';
import type { AssistClient, AssistOffer } from '@haus/core/assist';
import type { DiscoveryAdvertisementInput } from '@haus/core';
import { afterEach, describe, expect, it } from 'vitest';
import { AssistService } from '../../src/assist/index.js';
import {
  LanProtocolProbe,
  listPrivateLanIpv4Interfaces,
} from '../../src/commissioning/lan/probe.js';
import { announcement } from './support/announcement.js';

const phone: AssistClient = { clientId: 'phone', name: 'Phone', role: 'member', homeId: 'home' };
const offer: AssistOffer = {
  schema: 1,
  surface: 'phone',
  tasks: ['discovery.lan'],
  conditions: { network: 'lan', charging: true, saver: false },
};

/** What stays in the hub's database. */
function storage() {
  const saved = new Map<string, unknown>();
  const persistence = {
    save: async (kind: string, id: string, value: unknown) => void saved.set(`${kind}:${id}`, value),
    listByKind: async (kind: string, ids: readonly string[]) =>
      ids.flatMap((entryId) =>
        saved.has(`${kind}:${entryId}`) ? [{ entryId, value: saved.get(`${kind}:${entryId}`) }] : [],
      ),
  };
  return { getPersistence: () => persistence } as never;
}

describe('the decision to let clients help', () => {
  it('is off, and stays as it was after a restart', async () => {
    const home = storage();
    const before = new AssistService(undefined, undefined, home);
    expect(await before.offer(phone, offer)).toEqual({ refused: 'not_allowed' });
    await before.allow(true);
    expect(await before.offer(phone, offer)).toHaveProperty('expiresAt');
    before.onModuleDestroy();

    const after = new AssistService(undefined, undefined, home);
    // Who helped is forgotten. They offer again.
    expect(await after.status(true)).toMatchObject({ allowed: true, helpers: [], recent: [] });
    expect(await after.offer(phone, offer)).toHaveProperty('expiresAt');
    after.onModuleDestroy();
  });

  it('lets go of every helper when another hub takes over the home', async () => {
    let fenced = false;
    const transfer = {
      isFenced: () => fenced,
      assertNotFenced: () => {
        if (fenced) throw new Error('coordinator_fenced');
      },
    } as never;
    const assist = new AssistService(undefined, undefined, storage(), transfer);
    await assist.allow(true);
    await assist.offer(phone, offer);
    const listening = assist.listen(['_hue._tcp.local.'], 3_000);
    const job = await assist.claim('phone');
    if (!job || 'refused' in job) throw new Error('no work');
    fenced = true;
    expect(
      await assist.complete('phone', job.jobId, job.fence, { sightings: [], covered: [] }),
    ).toEqual({ refused: 'job_unknown' });
    expect(await listening).toEqual([]);
    expect(await assist.offer(phone, offer)).toEqual({ refused: 'not_allowed' });
    await expect(assist.allow(true)).rejects.toThrow('coordinator_fenced');
  });

  it('asks for what nobody has listened for yet, and the common services first', async () => {
    const assist = new AssistService(undefined, undefined, storage());
    await assist.allow(true);
    await assist.offer(phone, offer);
    const asked = async (covered: readonly string[]) => {
      const listening = assist.listen(['_deako._tcp.local.', '_hue._tcp.local.', '_x*'], 1_000);
      const job = await assist.claim('phone');
      if (!job || 'refused' in job) throw new Error('no work');
      await assist.complete('phone', job.jobId, job.fence, { sightings: [], covered });
      await listening;
      return job.payload;
    };
    expect(await asked(['_hue._tcp'])).toMatchObject({
      serviceTypes: ['_hue._tcp', '_deako._tcp'],
    });
    expect(await asked([])).toMatchObject({ serviceTypes: ['_deako._tcp', '_hue._tcp'] });
    assist.onModuleDestroy();
  });
});

describe('a device that a helper heard', () => {
  let device: Socket | undefined;
  let probe: LanProtocolProbe | undefined;
  afterEach(async () => {
    device?.close();
    await probe?.stop();
  });

  const [address] = listPrivateLanIpv4Interfaces();
  it.runIf(address)('is asked by the hub itself, at its own address', async () => {
    device = createSocket('udp4');
    const socket = device;
    await new Promise<void>((resolve) => socket.bind(0, address, resolve));
    socket.on('message', (question, from) => {
      expect(question.includes(Buffer.from('_hue'))).toBe(true);
      socket.send(announcement(address), from.port, from.address);
    });
    const heard: DiscoveryAdvertisementInput[] = [];
    probe = new LanProtocolProbe({
      mdnsPort: (socket.address() as AddressInfo).port,
      onAdvertisement: (advertisement) => heard.push(advertisement),
    });
    await probe.ask(new Map([[address, ['_hue._tcp.local.']]]), 300);
    const own = heard.filter(({ name }) => name === 'Hue Bridge').at(-1);
    expect(own).toMatchObject({ addresses: [address], port: 443, protocol: 'zeroconf' });
    expect(own?.details).toMatchObject({ bridgeid: '001788fffe000000' });
    expect(own?.reportedBy).toBeUndefined();
  });
});

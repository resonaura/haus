/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  listenRequest,
  parseAssistJob,
  parseAssistOffer,
  parseListenReport,
  parseListenRequest,
  sightingAdvertisement,
  type Sighting,
} from '../../src/assist/index.js';
import { DiscoveryRegistry } from '../../src/commissioning/discovery-deduplicator.js';

const request = listenRequest(['_hue._tcp.local.', '_shelly._tcp', '*', 'nonsense'], 60_000);
const hue: Sighting = {
  serviceType: '_hue._tcp',
  name: 'Hue Bridge',
  addresses: ['192.168.1.20'],
  port: 443,
  text: { bridgeid: '001788fffe000000' },
};
const report = (sighting: object) =>
  parseListenReport({ sightings: [{ ...hue, ...sighting }], covered: ['_hue._tcp'] }, request);

describe('devices that a client hears for the hub', () => {
  it('asks for service types only, for a short time', () => {
    expect(request).toEqual({ serviceTypes: ['_hue._tcp', '_shelly._tcp'], listenMs: 5_000 });
    expect(parseListenRequest(JSON.parse(JSON.stringify(request)))).toEqual(request);
    expect(parseListenRequest({ serviceTypes: '_hue._tcp', listenMs: 1 })).toBeUndefined();
  });

  it('takes what was asked for', () => {
    expect(report({ command: 'unlock' })).toEqual({ sightings: [hue], covered: ['_hue._tcp'] });
  });

  it.each([
    ['another service', { serviceType: '_ssh._tcp' }],
    ['an address outside a home', { addresses: ['8.8.8.8'] }],
    ['the hub itself', { addresses: ['127.0.0.1'] }],
    ['the hub itself over IPv6', { addresses: ['::1'] }],
    ['a name instead of an address', { addresses: ['evil.local'] }],
    ['no address', { addresses: [] }],
    ['a port that is none', { port: 70_000 }],
    ['a name of control characters', { name: '\u0000\u0007' }],
    ['text that is not text', { text: { key: { nested: true } } }],
    ['text without an end', { text: { key: 'x'.repeat(257) } }],
  ])('does not take %s', (_label, sighting) => {
    expect(report(sighting)).toBeUndefined();
  });

  it('adds a device to the list, and never changes one that the hub knows', () => {
    const registry = new DiscoveryRegistry();
    const seen = (sighting: Partial<Sighting>, by?: string) => {
      const input = sightingAdvertisement({ ...hue, ...sighting }, by ?? '');
      return registry.ingest(by ? input : { ...input, reportedBy: undefined });
    };
    const reported = seen({}, 'phone');
    expect(reported).toMatchObject({ reportedBy: 'phone', status: 'discovered' });
    // The same client may correct itself.
    expect(seen({ addresses: ['192.168.1.21'] }, 'phone').addresses).toContain('192.168.1.21');

    // The hub hears it as well, at another address. That is what counts.
    const own = seen({ addresses: ['192.168.1.22'] });
    expect(own.reportedBy).toBeUndefined();
    expect(own.addresses).toEqual(['192.168.1.22']);
    expect(seen({ addresses: ['192.168.1.66'] }, 'phone').addresses).toEqual(['192.168.1.22']);

    registry.markConfigured(own.id);
    expect(seen({ addresses: ['192.168.1.66'] }, 'phone')).toMatchObject({
      status: 'configured',
      addresses: ['192.168.1.22'],
    });
  });
});

describe('messages of a helper', () => {
  it('reads an offer, and leaves out work that it does not know', () => {
    const conditions = { network: 'lan', charging: false, level: 0.5, saver: false };
    const offer = { schema: 1, surface: 'phone', tasks: ['discovery.lan', 'mine.coins'] };
    expect(parseAssistOffer({ ...offer, conditions, admin: true })).toEqual({
      schema: 1,
      surface: 'phone',
      tasks: ['discovery.lan'],
      conditions,
    });
    expect(parseAssistOffer({ ...offer, conditions: { ...conditions, level: 5 } })).toBeUndefined();
    expect(parseAssistOffer({ ...offer, surface: 'toaster', conditions })).toBeUndefined();
  });

  it('reads work of a known kind only', () => {
    const job = {
      jobId: '0b7a4c3e-0000',
      task: 'discovery.lan',
      schema: 1,
      fence: 1,
      leaseUntil: 2,
      endsAt: 3,
      payload: {},
    };
    expect(parseAssistJob(job)).toEqual(job);
    expect(parseAssistJob({ ...job, task: 'shell' })).toBeUndefined();
    expect(parseAssistJob({ ...job, jobId: '../../x' })).toBeUndefined();
  });
});

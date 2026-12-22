/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readFileSync } from 'node:fs';
import { DEVICE_SERVICE_TYPES, parseListenReport, type ListenRequest } from '@haus/core/assist';
import { describe, expect, it, vi } from 'vitest';
import {
  listenOnNetwork,
  planSearches,
  type ServiceBrowser,
} from '../src/platform/assist/listen.js';

const request: ListenRequest = {
  serviceTypes: ['_hue._tcp', '_shelly._tcp', '_ssh._tcp', '_wled._tcp'],
  listenMs: 1_500,
};

describe('what a phone hears for its hub', () => {
  it('declares every service of the catalog to iOS, which lets it look for no other', () => {
    const app = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')) as {
      expo: { ios: { infoPlist: { NSBonjourServices: string[] } } };
    };
    const declared = app.expo.ios.infoPlist.NSBonjourServices;
    expect(DEVICE_SERVICE_TYPES.filter((type) => !declared.includes(type))).toEqual([]);
  });

  it('runs as many searches as the system allows, and leaves out what does not fit', () => {
    expect(planSearches(request, { atOnce: 1 })).toEqual([['_hue._tcp'], ['_shelly._tcp']]);
    const allowed = new Set(['_hue._tcp', '_wled._tcp']);
    expect(planSearches(request, { atOnce: 8, allowed })).toEqual([['_hue._tcp', '_wled._tcp']]);
  });

  it('reports devices with an address, and the services that it listened for', async () => {
    const stop = vi.fn();
    const open = (id: string): ServiceBrowser => ({
      stop,
      async scanFor(_seconds, type) {
        expect(id).toBe(`assist-${type}`);
        if (type === '_wled._tcp') throw new Error('too many searches');
        if (type !== '_hue._tcp') return [];
        return [
          { name: 'Hue Bridge', ipv4: '192.168.1.20', ipv6: 'fe80::1%en0', port: 443 },
          { name: 'No address yet', port: 443 },
        ];
      },
    });
    const report = await listenOnNetwork(
      request,
      new AbortController().signal,
      { atOnce: 4 },
      open,
    );
    expect(report).toEqual({
      sightings: [
        {
          serviceType: '_hue._tcp',
          name: 'Hue Bridge',
          addresses: ['192.168.1.20'],
          port: 443,
          text: {},
        },
      ],
      covered: ['_hue._tcp', '_shelly._tcp', '_ssh._tcp'],
    });
    expect(stop).toHaveBeenCalledTimes(4);
    // The hub takes exactly this.
    expect(parseListenReport(JSON.parse(JSON.stringify(report)), request)).toEqual(report);
  });

  it('stops every search when the phone goes into a pocket', async () => {
    const abort = new AbortController();
    const stop = vi.fn();
    const open = (): ServiceBrowser => ({ stop, scanFor: () => new Promise(() => undefined) });
    const listening = listenOnNetwork(request, abort.signal, { atOnce: 4 }, open);
    abort.abort();
    expect(stop).toHaveBeenCalledTimes(4);
    void listening.catch(() => undefined);
  });
});

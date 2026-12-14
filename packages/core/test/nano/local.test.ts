/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, it, expect } from 'vitest';
import { DirectLights, validLocalAddress, decodeWled } from '../../src/device/index.js';

const ip = '192.168.1.45';
const payload = (on = true, mac = '60019423b441') =>
  JSON.stringify({ info: { mac, name: 'Desk' }, state: { on, bri: 128 } });
describe('Local WLED', () => {
  it('rejects public, loopback, link-local and ambiguous hosts and malformed replies', () => {
    for (const address of [
      '8.8.8.8',
      '169.254.169.254',
      '127.0.0.1',
      '[::1]',
      '192.168.1.01',
      '10.0.0.1:80',
      '172.32.0.1',
      '10.0.0.1@evil',
    ])
      expect(validLocalAddress(address)).toBe(false);
    expect(validLocalAddress('172.31.0.1')).toBe(true);
    for (const raw of [
      '{}',
      payload().replace('128', '256'),
      payload().replace('true', '0'),
      payload(true, 'bad'),
    ])
      expect(() => decodeWled(raw)).toThrow();
  });
  it('keeps one stable device through address changes and confirms explicit command results', async () => {
    let on = true;
    const writes: string[] = [];
    const client = new DirectLights({
      request: async (url, init) => {
        expect(url).toMatch(/^http:\/\/192\.168\.1\.\d+\/json\/si$/);
        expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
        if (init.method === 'POST') {
          writes.push(String(init.body));
          on = false;
        }
        return new Response(payload(on));
      },
    });
    const initial = await client.connect(ip);
    const next = await client.connect('192.168.1.46');
    expect(initial.id).toBe(next.id);
    expect(client.registry.listDevices()).toHaveLength(1);
    const state = await client.execute({
      id: '1',
      capabilityId: 'on_off',
      endpointId: next.endpoints[0].id,
      operation: 'turn_off',
      arguments: {},
    });
    expect(state.endpoints[0].readings.on_off.value).toBe(false);
    expect(writes).toEqual(['{"on":false,"v":true}']);
    client.close();
    await expect(client.connect(ip)).rejects.toThrow();
  });
  it('blocks writes after DHCP reassignment, on backgrounding and on oversized responses', async () => {
    let active: (value: boolean) => void = () => {
      throw new Error('missing listener');
    };
    let requests = 0;
    const client = new DirectLights({
      subscribeActivity: (listener) => {
        active = listener;
        return () => {
          requests = -1;
        };
      },
      request: async (_url, init) => {
        expect(init.method).toBe('GET');
        requests++;
        return new Response(
          requests === 1
            ? payload()
            : requests === 2
              ? payload(false, 'ccffee123456')
              : ' '.repeat(32769),
        );
      },
    });
    const first = await client.connect(ip);
    await expect(
      client.execute({
        id: '1',
        capabilityId: 'on_off',
        endpointId: first.endpoints[0].id,
        operation: 'turn_off',
        arguments: {},
      }),
    ).rejects.toThrow('identity-changed');
    await expect(client.connect(ip)).rejects.toThrow('oversized-reply');
    active(false);
    await expect(client.refresh(first.id)).rejects.toThrow('inactive');
    expect(requests).toBe(3);
    client.close();
    expect(requests).toBe(-1);
  });
});

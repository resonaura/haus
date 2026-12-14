/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { DeviceRegistry } from './registry.js';
import type { HausDevice } from './types.js';
import type { Command } from '../types.js';

// Only built-in bindings are executable. The data cannot supply URLs, headers,
// script, expressions, methods or a replacement for this implementation.
export const wledSpec = {
  schema: 'haus.driver.v1',
  domain: 'wled',
  version: 1,
  transport: 'http',
  discovery: '_wled._tcp',
  onboarding: 'manual-ipv4',
  path: '/json/si',
  identity: 'info.mac',
  readings: { on_off: 'state.on', brightness: 'state.bri' },
  permissions: ['lan.read', 'lan.write'],
  operations: ['turn_on', 'turn_off', 'set_brightness'],
  limits: { responseBytes: 32768, timeoutMs: 4000, devices: 32, concurrency: 1 },
  targets: ['desktop', 'mobile'],
} as const;

export function validLocalAddress(input: string) {
  const pieces = input.split('.');
  if (pieces.length !== 4 || pieces.some((s) => !/^(0|[1-9]\d{0,2})$/.test(s) || Number(s) > 255))
    return false;
  const [a, b, , host] = pieces.map(Number);
  return (
    host > 0 &&
    host < 255 &&
    (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
  );
}
function record(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}
export function decodeWled(text: string) {
  if (text.length > wledSpec.limits.responseBytes) throw new Error('oversized-reply');
  const doc: unknown = JSON.parse(text);
  if (!record(doc) || !record(doc.info) || !record(doc.state)) throw new Error('invalid-wled');
  const { mac, name } = doc.info;
  const { on, bri } = doc.state;
  if (
    typeof mac !== 'string' ||
    !/^[\da-f]{12}$/.test(mac) ||
    mac === '000000000000' ||
    typeof on !== 'boolean' ||
    typeof bri !== 'number' ||
    !Number.isInteger(bri) ||
    bri < 0 ||
    bri > 255
  )
    throw new Error('unsupported-wled');
  return {
    mac,
    name:
      typeof name === 'string' && name.length <= 64 && /^[\p{L}\p{N} ._-]+$/u.test(name)
        ? name
        : 'WLED',
    on,
    bri,
  };
}
type State = ReturnType<typeof decodeWled>;
type Intent = { on: boolean } | { bri: number };
export interface LocalPort {
  request: (url: string, init: RequestInit) => Promise<Response>;
  loadAddress?: () => Promise<string | undefined>;
  saveAddress?: (ip: string) => Promise<void>;
  foreground?: () => boolean;
  subscribeActivity?: (setActive: (active: boolean) => void) => () => void;
}

async function readReply(response: Response, signal: AbortSignal) {
  if (
    !response.ok ||
    response.redirected ||
    !response.body ||
    Number(response.headers.get('content-length')) > wledSpec.limits.responseBytes
  )
    throw new Error('invalid-response');
  const reader = response.body.getReader();
  const buffer = new Uint8Array(wledSpec.limits.responseBytes);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error('inactive');
      if (done) break;
      if (value.length > buffer.length - offset) throw new Error('oversized-reply');
      buffer.set(value, offset);
      offset += value.length;
    }
    return decodeWled(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset)));
  } finally {
    reader.releaseLock();
  }
}

export class DirectLights {
  readonly registry = new DeviceRegistry();
  private readonly port: LocalPort;
  private readonly unsubscribe?: () => void;
  private flight?: AbortController;
  private closed = false;
  private active: boolean;
  constructor(port: LocalPort) {
    this.port = port;
    this.active = port.foreground?.() ?? true;
    this.unsubscribe = port.subscribeActivity?.((active) => {
      this.active = active;
      if (!active) this.flight?.abort();
    });
  }
  async lastAddress() {
    const value = await this.port.loadAddress?.();
    return value && validLocalAddress(value) ? value : '';
  }
  private async probe(ip: string, signal: AbortSignal, intent?: Intent) {
    if (!validLocalAddress(ip) || this.closed || !this.active || signal.aborted)
      throw new Error('local-access-denied');
    const url = 'http://' + ip + wledSpec.path;
    const response = await this.port.request(url, {
      method: intent ? 'POST' : 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal,
      ...(intent
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...intent, v: true }),
          }
        : {}),
    });
    return readReply(response, signal);
  }
  private store(ip: string, state: State): HausDevice {
    const id = 'wled:' + state.mac;
    const old = this.registry.getDevice(id);
    const source = { instanceId: 'wled', externalId: state.mac };
    return this.registry.registerDevice({
      ...old,
      id,
      stableKey: id,
      source,
      sourceRefs: [{ ...source, protocol: 'vendor' }],
      address: ip,
      name: state.name,
      category: 'lighting',
      model: 'WLED',
      connectivity: { protocol: 'local_ip', address: ip },
      availability: 'online',
      endpoints: [
        {
          id: id + ':light',
          name: state.name,
          category: 'lighting',
          address: ip,
          capabilities: [
            { id: 'on_off', kind: 'on_off', readable: true, operations: ['turn_on', 'turn_off'] },
            {
              id: 'brightness',
              kind: 'brightness',
              readable: true,
              operations: ['set_brightness'],
              minimum: 1,
              maximum: 255,
              step: 1,
            },
          ],
          readings: {
            on_off: { value: state.on, freshness: 'live' },
            brightness: { value: state.bri, freshness: 'live' },
          },
        },
      ],
    });
  }
  private async request(ip: string, expected?: HausDevice, intent?: Intent) {
    if (this.closed || !this.active || this.flight) throw new Error('busy-or-inactive');
    if (!expected && this.registry.listDevices().length >= wledSpec.limits.devices)
      throw new Error('device-limit');
    const controller = new AbortController();
    this.flight = controller;
    const timeout = setTimeout(() => controller.abort(), wledSpec.limits.timeoutMs);
    try {
      let state = await this.probe(ip, controller.signal);
      if (expected && expected.source.externalId !== state.mac) throw new Error('identity-changed');
      if (intent) {
        const reply = await this.probe(ip, controller.signal, intent);
        if (
          reply.mac !== state.mac ||
          ('on' in intent ? reply.on !== intent.on : reply.bri !== intent.bri)
        )
          throw new Error('unconfirmed');
        state = reply;
      }
      if (this.closed || controller.signal.aborted) throw new Error('inactive');
      return this.store(ip, state);
    } catch (error) {
      if (expected && !this.closed)
        this.registry.updateDevice(expected.id, { availability: 'unknown' });
      throw error;
    } finally {
      clearTimeout(timeout);
      controller.abort();
      this.flight = undefined;
    }
  }
  async connect(ip: string) {
    return this.request(ip);
  }
  async remember(ip: string) {
    if (!this.registry.listDevices().some((d) => d.address === ip))
      throw new Error('unknown-device');
    await this.port.saveAddress?.(ip);
  }
  async refresh(id: string) {
    const d = this.registry.getDevice(id);
    if (!d?.address) throw new Error('unknown-device');
    return this.request(d.address, d);
  }
  async execute(command: Command) {
    const d = this.registry.getDeviceByEndpointId(command.endpointId);
    if (!d?.address) throw new Error('unknown-endpoint');
    const { capabilityId, operation } = command;
    if (capabilityId === 'on_off' && (operation === 'turn_on' || operation === 'turn_off'))
      return this.request(d.address, d, { on: operation === 'turn_on' });
    const { value } = command.arguments;
    if (
      capabilityId === 'brightness' &&
      operation === 'set_brightness' &&
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 255
    )
      return this.request(d.address, d, { bri: value });
    throw new Error('unsupported-command');
  }
  close() {
    this.closed = true;
    this.flight?.abort();
    this.unsubscribe?.();
    this.registry.clear();
  }
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Reads the hub's devices, rooms and scenes as the few things that this page shows. */
export interface Level {
  readonly capability: string;
  readonly name: string;
  /** From 0 to 100, or nothing when the hub does not know. */
  readonly value: number | undefined;
}

export interface Thing {
  readonly id: string;
  readonly device: string;
  readonly endpoint: string;
  readonly name: string;
  readonly room: string;
  readonly state: string;
  readonly on: boolean;
  readonly reachable: boolean;
  readonly switches: boolean;
  readonly level: Level | undefined;
}

export interface Named {
  readonly id: string;
  readonly name: string;
  readonly room: string;
}

export interface Command {
  readonly endpointId: string;
  readonly capability: string;
  readonly command: string;
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Readonly<Record<string, unknown>>)[name]
    : undefined;
}

export function list(value: unknown, name: string): readonly unknown[] {
  const found = field(value, name);
  return Object.prototype.toString.call(found) === '[object Array]' ? (found as unknown[]) : [];
}

const text = (value: unknown, name: string): string => {
  const found = field(value, name);
  return typeof found === 'string' ? found : '';
};
const number = (value: unknown, name: string): number | undefined => {
  const found = field(value, name);
  return typeof found === 'number' && isFinite(found) ? found : undefined;
};
const isOn = (value: unknown): boolean =>
  value === true || (typeof value === 'string' && /^(on|true)$/i.test(value));

/** The same tests of a lamp that the other clients use. */
const LAMP = /^(brightness|color|color_hsv|hs_color|rgb_color|xy_color|color_temp)$/;
/** What moves behind a window. A garage door or a gate is a cover too, and stays out of this. */
const BLIND = /blind|curtain|shade|shutter|window_cover/;

function readings(caps: Readonly<Record<string, unknown>>, state: unknown): string {
  const parts: string[] = [];
  const warm = number(state, 'temperature');
  const damp = number(state, 'humidity');
  if (caps.temperature && warm !== undefined) parts.push(`${Math.round(warm * 10) / 10}°`);
  if (caps.humidity && damp !== undefined) parts.push(`${Math.round(damp)}%`);
  if (caps.contact) {
    const open = field(state, 'contact');
    if (open !== undefined) parts.push(isOn(open) || open === 'open' ? 'Open' : 'Closed');
  }
  if (caps.lock) {
    const lock = field(state, 'lock');
    if (lock !== undefined)
      parts.push(lock === true || lock === 'locked' ? 'Locked' : 'Not locked');
  }
  return parts.join(' · ');
}

function thing(device: unknown, endpoint: unknown, alone: boolean, states: unknown) {
  const id = text(endpoint, 'id');
  const state = field(states, id);
  const caps: Record<string, unknown> = {};
  const capabilities = list(endpoint, 'capabilities');
  let lamp = text(device, 'category') === 'lighting';
  for (let index = 0; index < capabilities.length; index++) {
    const name = text(capabilities[index], 'id');
    // What sets a device up is for the phone.
    if (field(capabilities[index], 'entityCategory')) continue;
    caps[name] = capabilities[index];
    if (LAMP.test(name)) lamp = true;
  }
  const kind = `${text(device, 'deviceType')} ${text(caps.position, 'deviceClass')} ${text(caps.cover, 'deviceClass')}`;
  const category = text(device, 'category');
  const reachable = (text(endpoint, 'availability') || text(device, 'availability')) !== 'offline';
  const switches =
    Boolean(caps.on_off) &&
    (lamp || /^(power|generic|media)$/.test(category) || Boolean(caps.fan_speed));
  const on = isOn(field(state, 'on_off'));

  let level: Level | undefined;
  if (switches && caps.brightness) {
    const bright = number(state, 'brightness');
    const value = bright === undefined ? undefined : Math.round((bright / 255) * 100);
    level = { capability: 'brightness', name: 'Brightness', value: on ? value : 0 };
  } else if (switches && caps.fan_speed)
    level = { capability: 'fan_speed', name: 'Speed', value: number(state, 'percentage') };
  else if (caps.position && BLIND.test(kind))
    level = { capability: 'position', name: 'Open', value: number(state, 'position') };

  const known = readings(caps, state);
  let says = known;
  if (switches) {
    const size = on && level && level.value !== undefined ? `, ${level.value}%` : '';
    says = `${on ? 'On' : 'Off'}${size}`;
  } else if (caps.position || caps.cover) {
    const open = number(state, 'position');
    says = open === undefined ? '' : open > 0 ? `Open, ${Math.round(open)}%` : 'Closed';
  }
  if (!says && !switches && !level) return undefined;
  const own = text(endpoint, 'name');
  const whole = text(device, 'name');
  return {
    id: `${text(device, 'id')}/${id}`,
    device: text(device, 'id'),
    endpoint: id,
    name: alone || !own || own === whole ? whole : `${whole} ${own}`,
    room: text(endpoint, 'roomId') || text(device, 'roomId'),
    state: reachable ? says : 'Not reachable',
    on: reachable && (switches ? on : false),
    reachable,
    switches,
    level,
  };
}

/** What can be used comes first, and the order does not change with a state. */
export function readThings(devices: unknown, states: unknown): readonly Thing[] {
  const usable: Thing[] = [];
  const shown: Thing[] = [];
  const all = list(devices, 'devices');
  for (let index = 0; index < all.length; index++) {
    if (field(all[index], 'serviceDevice')) continue;
    const endpoints = list(all[index], 'endpoints');
    for (let part = 0; part < endpoints.length; part++) {
      const next = thing(
        all[index],
        endpoints[part],
        endpoints.length === 1,
        field(states, 'states'),
      );
      if (next) (next.switches || next.level ? usable : shown).push(next);
    }
  }
  return usable.concat(shown);
}

export function readNamed(body: unknown, name: string): readonly Named[] {
  const all = list(body, name);
  const named: Named[] = [];
  for (let index = 0; index < all.length; index++)
    named.push({
      id: text(all[index], 'id'),
      name: text(all[index], 'name'),
      room: text(all[index], 'roomId'),
    });
  return named;
}

export const switchCommand = ({ endpoint, on }: Thing): Command => ({
  endpointId: endpoint,
  capability: 'on_off',
  command: on ? 'turn_off' : 'turn_on',
});

/** The same commands that the other clients send for a level. */
export function levelCommand({ endpoint, level }: Thing, percent: number): Command | undefined {
  if (!level) return undefined;
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  if (level.capability !== 'brightness') {
    const parameters =
      level.capability === 'position' ? { value, position: value } : { value, percentage: value };
    return { endpointId: endpoint, capability: level.capability, command: 'set', parameters };
  }
  if (!value) return { endpointId: endpoint, capability: 'on_off', command: 'turn_off' };
  return {
    endpointId: endpoint,
    capability: 'on_off',
    command: 'turn_on',
    parameters: { brightness: Math.round((value * 255) / 100) },
  };
}

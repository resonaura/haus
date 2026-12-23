/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { ask, useProof } from './ask.js';
import { field, readNamed, readThings, type Command, type Named, type Thing } from './home.js';

const STATES_MS = 5000;
const REST_MS = 5 * 60 * 1000;
const SESSION_MS = 30 * 60 * 1000;
const SLOWEST_MS = 30000;

export type Phase = 'looking' | 'door' | 'code' | 'home' | 'unsafe' | 'new';

/** What the page knows. It is drawn again after every change. */
export const seen: {
  phase: Phase;
  hub: string;
  error: string;
  offline: boolean;
  busy: boolean;
  things: readonly Thing[];
  rooms: readonly Named[];
  scenes: readonly Named[];
} = {
  phase: 'looking',
  hub: 'Haus',
  error: '',
  offline: false,
  busy: false,
  things: [],
  rooms: [],
  scenes: [],
};

let changed: () => void = () => undefined;
let devices: unknown;
let states: unknown;
let pairing: unknown;
let poll: ReturnType<typeof setTimeout> | undefined;
let pause = STATES_MS;
let restAt = 0;
let sessionAt = 0;

function nameHub(body: unknown): void {
  const hub = field(body, 'hub');
  const name = field(hub, 'homeName') || field(hub, 'name');
  if (typeof name === 'string') seen.hub = name;
}

function leave(error: string): void {
  clearTimeout(poll);
  devices = states = undefined;
  seen.things = seen.rooms = seen.scenes = [];
  seen.phase = 'door';
  seen.error = error;
  seen.busy = false;
  changed();
}

/** Whether the answer is good. A session that ended leads back to the door. */
function good(status: number): boolean {
  if (status === 401) leave('This TV has to be let in again.');
  seen.offline = status === 0 || status >= 500;
  return status >= 200 && status < 300;
}

function again(): void {
  clearTimeout(poll);
  poll = setTimeout(look, pause);
}

/** Rooms, scenes and devices change seldom, so they are asked for seldom. */
function lookAtRest(): void {
  restAt = Date.now();
  ask('GET', '/api/devices', undefined, (status, body) => {
    if (good(status)) {
      devices = body;
      seen.things = readThings(devices, states);
    }
    changed();
  });
  ask('GET', '/api/rooms', undefined, (status, body) => {
    if (good(status)) seen.rooms = readNamed(body, 'rooms');
    changed();
  });
  ask('GET', '/api/scenes', undefined, (status, body) => {
    if (good(status)) seen.scenes = readNamed(body, 'scenes');
    changed();
  });
}

function look(): void {
  if (seen.phase !== 'home') return;
  const now = Date.now();
  if (now - sessionAt > SESSION_MS) {
    sessionAt = now;
    ask('POST', '/api/web/auth/refresh', {}, (status, body) => {
      if (good(status)) useProof(field(body, 'csrfToken'));
    });
  }
  if (now - restAt > REST_MS) lookAtRest();
  ask('GET', '/api/states', undefined, (status, body) => {
    if (seen.phase !== 'home') return;
    if (good(status)) {
      states = body;
      seen.things = readThings(devices, states);
      pause = STATES_MS;
    } else if (seen.phase === 'home') pause = Math.min(SLOWEST_MS, pause * 2);
    changed();
    if (seen.phase === 'home') again();
  });
}

function enter(body: unknown): void {
  useProof(field(body, 'csrfToken'));
  seen.phase = 'home';
  seen.error = '';
  sessionAt = Date.now();
  pause = STATES_MS;
  lookAtRest();
  look();
}

/** Whether somebody is let in already, which the hub knows by its cookie. */
export function start(draw: () => void): void {
  changed = draw;
  ask('GET', '/api/web/auth/status', undefined, (status, body) => {
    nameHub(body);
    if (field(body, 'authenticated') === true) enter(body);
    else if (status >= 200 && status < 300) seen.phase = 'door';
    else {
      seen.phase = 'door';
      seen.error = 'The hub does not answer.';
    }
    changed();
  });
}

export function knock(): void {
  if (seen.busy) return;
  seen.busy = true;
  seen.error = '';
  changed();
  ask('POST', '/api/web/auth/challenge', {}, (status, body) => {
    seen.busy = false;
    nameHub(body);
    if (field(body, 'error') === 'origin_required') seen.phase = 'unsafe';
    else if (status < 200 || status >= 300)
      seen.error = status === 429 ? 'Too many tries. Wait a minute.' : 'The hub does not answer.';
    // The first screen of a new home becomes its owner, and a TV should not be that.
    else if (field(body, 'firstOnboarding') === true) {
      useProof(field(body, 'csrfToken'));
      stopKnocking('new');
    } else {
      useProof(field(body, 'csrfToken'));
      pairing = field(body, 'pairingSessionId');
      seen.phase = 'code';
    }
    changed();
  });
}

export function stopKnocking(next: Phase = 'door'): void {
  ask('POST', '/api/web/auth/cancel', {}, () => undefined);
  seen.phase = next;
  changed();
}

export function tellCode(code: string): void {
  seen.busy = true;
  changed();
  const body = {
    pairingSessionId: pairing,
    challengeCode: code,
    clientName: 'Haus on an older TV',
  };
  ask('POST', '/api/web/auth/complete', body, (status, answer) => {
    seen.busy = false;
    if (status >= 200 && status < 300) enter(answer);
    else {
      seen.phase = 'door';
      seen.error =
        status === 429
          ? 'Too many wrong codes. Wait five minutes.'
          : 'The code did not match. Ask for a new one.';
    }
    changed();
  });
}

/** Sends one command, and asks how things are soon after. It is never sent twice. */
export function send(item: Thing, command: Command | undefined): void {
  if (!command || !item.reachable || seen.offline) return;
  const path = `/api/devices/${encodeURIComponent(item.device)}/command`;
  ask('POST', path, command, (status) => {
    if (!good(status) && seen.phase === 'home') seen.error = `${item.name} did not answer.`;
    else seen.error = '';
    changed();
    pause = 700;
    if (seen.phase === 'home') again();
  });
}

export function run(scene: Named): void {
  if (seen.busy || seen.offline) return;
  seen.busy = true;
  changed();
  ask('POST', `/api/scenes/${encodeURIComponent(scene.id)}/activate`, {}, (status) => {
    seen.busy = false;
    seen.error = good(status) || seen.phase !== 'home' ? seen.error : `${scene.name} did not run.`;
    changed();
    pause = 700;
    if (seen.phase === 'home') again();
  });
}

export function signOut(): void {
  ask('POST', '/api/web/auth/logout', {}, () => leave(''));
}

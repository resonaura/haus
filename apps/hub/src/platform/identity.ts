/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** What every hub was called before each got a name of its own. Hubs of that time keep it. */
const SHARED = { hubId: 'hub-standalone-01', homeId: 'home-default' } as const;
export const IDENTITY_FILENAME = 'identity.json';
/** What a hub leaves in its directory from the first start on, and what a backup brings there. */
const TRACES = ['haus.sqlite', 'hub-stats.sqlite', 'secrets.key', 'restore'] as const;

export interface HubIdentity {
  readonly hubId: string;
  readonly homeId: string;
}

function read(path: string): HubIdentity | undefined {
  if (!existsSync(path)) return undefined;
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof value === 'object' && value !== null && 'hubId' in value && 'homeId' in value) {
    const { hubId, homeId } = value;
    const valid = (id: unknown): id is string =>
      typeof id === 'string' && /^[a-z0-9][a-z0-9-]{2,63}$/.test(id);
    if (valid(hubId) && valid(homeId)) return { hubId, homeId };
  }
  // Under another name nobody who is paired would find the hub again.
  throw new Error('invalid_hub_identity');
}

/**
 * The names under which a hub and its home are found, paired and remembered. A new hub makes them
 * up once and keeps them beside its data. One that was there before keeps the shared ones, since
 * its pairings, its peers and its MQTT topics carry them.
 */
export function hubIdentity(directory: string): HubIdentity {
  const root = resolve(directory);
  const path = join(root, IDENTITY_FILENAME);
  const known = read(path);
  if (known) return known;
  if (TRACES.some((name) => existsSync(join(root, name)))) return SHARED;
  const made: HubIdentity = {
    hubId: `hub-${randomBytes(6).toString('hex')}`,
    homeId: `home-${randomBytes(6).toString('hex')}`,
  };
  const temporary = join(root, `.identity-${randomUUID()}`);
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    writeFileSync(temporary, `${JSON.stringify(made, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  } catch {
    // Without a place to keep it, a name would be another one after each start.
    return SHARED;
  }
  try {
    // Whoever is first gives the name, and it is never there in half.
    linkSync(temporary, path);
    return made;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return hubIdentity(directory);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Puts the identity where the parts of the hub look for it. A name given from outside stays. */
export function assumeIdentity(env: NodeJS.ProcessEnv): void {
  if (env.HAUS_HUB_ID || env.HAUS_HOME_ID) return;
  const { hubId, homeId } = hubIdentity(env.HAUS_DATA_DIR || env.HAUS_DATA || '/data');
  env.HAUS_HUB_ID = hubId;
  env.HAUS_HOME_ID = homeId;
}

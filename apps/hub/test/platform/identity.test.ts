/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { assumeIdentity, hubIdentity } from '../../src/platform/identity.js';

const SHARED = { hubId: 'hub-standalone-01', homeId: 'home-default' };
let root: string;
beforeEach(() => (root = mkdtempSync(join(tmpdir(), 'haus-identity-'))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('gives two new hubs names of their own, which each keeps', () => {
  const [first, second] = [join(root, 'a'), join(root, 'b')];
  const identity = hubIdentity(first);
  expect(identity.hubId).toMatch(/^hub-[a-f0-9]{12}$/);
  expect(identity.homeId).toMatch(/^home-[a-f0-9]{12}$/);
  expect(hubIdentity(second)).not.toEqual(identity);
  // What a hub leaves behind later does not make it an old one.
  writeFileSync(join(first, 'haus.sqlite'), '');
  expect(hubIdentity(first)).toEqual(identity);
  expect(readdirSync(first).sort()).toEqual(['haus.sqlite', 'identity.json']);
});

it.each(['haus.sqlite', 'secrets.key'])('leaves the name of a hub that already has %s', (file) => {
  writeFileSync(join(root, file), '');
  expect(hubIdentity(root)).toEqual(SHARED);
  expect(existsSync(join(root, 'identity.json'))).toBe(false);
});

it('does not start under another name when its own cannot be read', () => {
  writeFileSync(join(root, 'identity.json'), '{"hubId":"x"}');
  expect(() => hubIdentity(root)).toThrow('invalid_hub_identity');
});

it('keeps the shared name where it can keep no other', () => {
  writeFileSync(join(root, 'file'), '');
  expect(hubIdentity(join(root, 'file', 'data'))).toEqual(SHARED);
});

it('does not touch names that are given from outside', () => {
  const env: NodeJS.ProcessEnv = { HAUS_DATA_DIR: root, HAUS_HUB_ID: 'hub-cellar' };
  assumeIdentity(env);
  expect(env).toEqual({ HAUS_DATA_DIR: root, HAUS_HUB_ID: 'hub-cellar' });
  const own: NodeJS.ProcessEnv = { HAUS_DATA_DIR: root };
  assumeIdentity(own);
  expect({ hubId: own.HAUS_HUB_ID, homeId: own.HAUS_HOME_ID }).toEqual(hubIdentity(root));
});

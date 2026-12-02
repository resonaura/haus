/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { test, onTestFinished } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SharedConfig } from '@haus/hub/preferences';
import { openTestCatalog } from '../support/catalog.js';

test('shared preferences use revision guards and reject credentials or arbitrary settings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'haus-shared-config-'));
  const catalog = await openTestCatalog(join(root, 'haus.sqlite'));
  const shared = new SharedConfig(catalog.transactions);
  await shared.ready;
  onTestFinished(async () => {
    await catalog.close();
    await rm(root, { recursive: true, force: true });
  });

  assert.equal((await shared.get()).revision, '0');
  const first = await shared.patch('0', { roomIcons: { narnia: 'moon' } });
  assert.equal((await shared.patch('0', { favorites: ['bad'] })).conflict, true);
  assert.deepEqual((await shared.get()).value, { roomIcons: { narnia: 'moon' } });
  assert.notEqual(
    (await shared.patch(first.revision, { favorites: ['lamp'] })).revision,
    first.revision,
  );
  const selected = await shared.patch(shared.revision, {
    mqttExportDevices: ['matter-device-1', 'virtual-switch-2'],
  });
  assert.deepEqual(selected.value.mqttExportDevices, ['matter-device-1', 'virtual-switch-2']);
  await assert.rejects(
    shared.patch(selected.revision, { mqttExportDevices: ['duplicate', 'duplicate'] }),
    /invalid_shared_config/,
  );
  await assert.rejects(
    shared.patch(selected.revision, { mqttExportDevices: ['x'.repeat(513)] }),
    /invalid_shared_config/,
  );
  await assert.rejects(
    shared.patch(selected.revision, { mqttExportDevices: [42] }),
    /invalid_shared_config/,
  );
  await assert.rejects(
    shared.patch(shared.revision, { access_token: 'secret' }),
    /invalid_shared_config/,
  );
});

test('shared selections and server assignments persist without replacing other preferences', async () => {
  const root = await mkdtemp(join(tmpdir(), 'haus-shared-config-'));
  const database = join(root, 'haus.sqlite');
  const catalog = await openTestCatalog(database);
  const shared = new SharedConfig(catalog.transactions);
  await shared.ready;
  onTestFinished(async () => {
    await catalog.close();
    await rm(root, { recursive: true, force: true });
  });

  const first = await shared.patch('0', {
    favorites: ['light.narnia'],
    roomIcons: { narnia: 'moon' },
    mqttExportDevices: ['matter-device-1'],
  });
  const serverDevices = {
    'home-assistant': { areaId: 'narnia' },
    'node-miku': { name: 'Miku', areaId: 'narnia' },
    'node-laptop': { name: 'Black Laptop', areaId: 'narnia' },
  };
  const saved = await shared.patch(first.revision, { serverDevices });
  assert.deepEqual(saved.value.serverDevices, serverDevices);
  assert.deepEqual(saved.value.favorites, ['light.narnia']);
  assert.deepEqual(saved.value.roomIcons, { narnia: 'moon' });
  assert.deepEqual(saved.value.mqttExportDevices, ['matter-device-1']);

  const restoredCatalog = await openTestCatalog(database);
  const restored = new SharedConfig(restoredCatalog.transactions);
  await restored.ready;
  assert.deepEqual(await restored.get(), saved);
  assert.equal((await shared.patch(first.revision, { serverDevices: {} })).conflict, true);
  assert.deepEqual((await shared.get()).value.serverDevices, serverDevices);
  assert.deepEqual((await restored.get()).value.mqttExportDevices, ['matter-device-1']);
  await restoredCatalog.close();
});

test('shared remotes validate untrusted input and persist across Hub catalog reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'haus-shared-remotes-'));
  const database = join(root, 'haus.sqlite');
  const catalog = await openTestCatalog(database);
  const shared = new SharedConfig(catalog.transactions);
  await shared.ready;
  onTestFinished(async () => {
    await catalog.close();
    await rm(root, { recursive: true, force: true });
  });

  await assert.rejects(
    shared.patch('0', { remotes: ['not-an-object'] }),
    /invalid_shared_config/,
  );

  const saved = await shared.patch('0', {
    remotes: {
      tv: {
        id: 'tv',
        name: 'TV',
        columns: 3,
        rows: 3,
        listen: true,
        items: [
          {
            type: 'button',
            id: 'pwr',
            col: 0,
            row: 0,
            colSpan: 1,
            rowSpan: 1,
            key: {
              label: 'Power',
              icon: 'power',
              tone: 'danger',
              signals: ['NEC:0x4:0x8'],
              binding: { kind: 'scene', entityId: 'scene.movie' },
            },
          },
        ],
      },
      bogus: { id: '../bad', columns: 99, rows: 99 },
    },
  });

  assert.deepEqual(Object.keys(saved.value.remotes as Record<string, unknown>), ['tv']);
  const restoredCatalog = await openTestCatalog(database);
  const restored = new SharedConfig(restoredCatalog.transactions);
  await restored.ready;
  assert.deepEqual(await restored.get(), saved);
  await restoredCatalog.close();
});

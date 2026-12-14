/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DevNanoUpdates } from '../../../apps/hub/src/commissioning/updates/nano.ts';
import { enroll, devSigner, rotateDev, privateDirectory } from '../../../scripts/updates/trust.ts';
import { nanoInputs, publish } from '../../../scripts/updates/publish.ts';
import { simulatedNano } from '../../../scripts/updates/server.ts';
import { UpdateJournal, VirtualSlots } from '../../../scripts/updates/journal.ts';
import { cache, root } from './sdk.ts';

// Run as its own process. No configured Hub, physical device or real Dev key.
const temp = mkdtempSync(join(cache, 'smoke-'));
const device = join(temp, 'fixture');
const secret = randomBytes(40);
try {
  privateDirectory(device);
  const keys = join(temp, 'keys');
  const cert = rotateDev(keys, secret, Date.now());
  enroll(join(device, 'enrolled.json'), cert, cert.root, 'dev', Date.now());
  const signer = devSigner(keys, secret, Date.now());
  const token = randomBytes(32).toString('hex');
  writeFileSync(join(device, 'token'), token, { mode: 0o600, flag: 'wx' });
  process.env.HAUS_DEV_NANO_DIRS = device;
  process.env.NODE_ENV = 'production';
  const base = { checkedAt: new Date().toISOString(), total: 0, availableCount: 0, items: [] };
  assert.equal((await new DevNanoUpdates().merge(base)).total, 0);
  process.env.NODE_ENV = 'development';
  const adapter = new DevNanoUpdates();
  const { parts, spec } = nanoInputs(process.argv[2] ?? 'p4-c5-h2');
  const bundle = await publish(
    join(temp, 'repo'),
    signer,
    spec,
    parts,
    1,
    '0.1.14',
    Date.now(),
    'Local smoke',
    JSON.parse(readFileSync(join(root, 'firmware/nano/sdk-lock.json'), 'utf8')),
  );
  const journal = new UpdateJournal(
    join(device, 'journal'),
    spec,
    () => cert,
    new VirtualSlots(join(device, 'slots')),
    Date.now,
  );
  const server = await simulatedNano('fixture', bundle, token, journal, {
    automatic: false,
    paused: false,
    startUtcMinute: 0,
    endUtcMinute: 0,
    rolloutPercent: 100,
  });
  server.listen(join(device, 'api.sock'));
  await once(server, 'listening');
  try {
    const next = await adapter.merge(base);
    assert.equal(next.availableCount, 1);
    assert.equal(next.items[0].release?.parts.length, parts.length);
    const op = await adapter.install(next.items[0].id);
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await adapter.operation(op.operationId);
      if (result?.phase === 'committed') break;
      await delay(100);
    }
    const installed = await adapter.merge(base);
    assert.equal(installed.availableCount, 0);
    assert.equal(installed.items[0].updatePhase, 'committed');
    assert.deepEqual(
      journal.snapshot().inventory.parts.map((p) => p.sha256),
      parts.map((p) => p.expected),
    );
    console.log(
      'SIMULATION_VERIFIED',
      spec.target.board,
      parts.length,
      'images',
      installed.items[0].updatePhase,
    );
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  }
} finally {
  secret.fill(0);
  rmSync(temp, { recursive: true, force: true });
}

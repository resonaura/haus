/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { before, after, it } from 'node:test';
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  cpSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  canonical,
  parseCanonical,
  eligible,
  planRelease,
  type ReleaseManifest,
} from '../../packages/core/src/protocol/releases.ts';
import { devSigner, enroll, rotateDev, verifyMetadata } from './trust.ts';
import { publish, nanoInventory } from './publish.ts';
import { importBundle, verifyBundle } from './bundle.ts';
import { terminal, UpdateJournal, VirtualSlots } from './journal.ts';
import { checkImage, inspectOutput, profile } from '../../firmware/nano/boards/profiles.ts';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'haus-updates-')));
const keys = join(root, 'keys'),
  now = Date.now(),
  spec = nanoInventory('p4-c5-h2');
const password = Buffer.alloc(32, 23);
let signer: ReturnType<typeof devSigner>;
async function release(sequence: number) {
  const parts = spec.parts.map(({ role, hardware, requires, securityVersion, abi }) => {
    const source = join(root, role + '.bin');
    writeFileSync(source, Buffer.alloc(103000, sequence + role.length));
    return { role, hardware, requires, securityVersion, abi, source };
  });
  return publish(join(root, 'dev'), signer, spec, parts, sequence, '1.0.0', now, 'Dev', []);
}
let first: string, second: string, raw: string, manifest: ReleaseManifest;
before(async () => {
  rotateDev(keys, password, now);
  signer = devSigner(keys, password, now);
  first = await release(1);
  second = await release(2);
  raw = readFileSync(join(first, 'manifest.json'), 'utf8');
  manifest = verifyMetadata(raw, signer.cert, 'dev', now);
});
after(() => rmSync(root, { force: true, recursive: true }));

it('pins the out-of-band root, rejects stale grants and separates signing keys', () => {
  const file = join(root, 'trust');
  const { cert } = signer;
  assert.throws(() => enroll(file, cert, 'wrong', 'dev', now));
  assert.throws(() => enroll(file, cert, cert.root, 'production', now));
  enroll(file, cert, cert.root, 'dev', now);
  assert.throws(() => devSigner(keys, Buffer.alloc(32), now));
  const newer = rotateDev(keys, password, now, cert);
  enroll(file, newer, cert.root, 'dev', now);
  assert.throws(() => enroll(file, cert, cert.root, 'dev', now), /stale/);
  assert.throws(() => verifyMetadata(raw, newer, 'dev', now), /signature/);
  assert.notEqual(newer.grant.metadata, newer.grant.artifact);
  assert.equal(newer.root, cert.root);
  assert.equal(devSigner(keys, password, now).cert.grant.generation, 2);
});
it('rejects untrusted time, expiry, future releases, ambiguous JSON, substitutions and domain changes', () => {
  for (const clock of [0, NaN, now - 1, manifest.expires, signer.cert.grant.expires])
    assert.throws(() => verifyMetadata(raw, signer.cert, 'dev', clock));
  assert.throws(() => verifyMetadata(raw, signer.cert, 'production', now));
  for (const body of [
    raw.replace('Ed25519', 'rsa'),
    raw.replace('1.0.0', '1.0.1'),
    raw.replace('{"algorithm":', '{"algorithm":"Ed25519","algorithm":'),
    ' ' + raw,
    raw.replace('main', '../../x'),
  ])
    assert.throws(() => verifyMetadata(body, signer.cert, 'dev', now));
  assert.throws(() => parseCanonical('['.repeat(13) + ']'.repeat(13)));
  assert.throws(() => parseCanonical('{"x":1.0}'));
  assert.throws(() => canonical(NaN));
});
it('stages only exact files and rejects mutation, unexpected entries, links and immutable ID collisions', async () => {
  const copy = join(root, 'copy');
  cpSync(first, copy, { recursive: true });
  const repo = join(root, 'repo');
  const validate = () => verifyBundle(copy, signer.cert, spec, now);
  const path = join(copy, manifest.artifacts[0].sha256);
  const original = readFileSync(path);
  writeFileSync(path, Buffer.alloc(original.length));
  await assert.rejects(validate, /integrity/);
  writeFileSync(path, Buffer.alloc(original.length + 1));
  await assert.rejects(validate, /size/);
  unlinkSync(path);
  symlinkSync(join(first, manifest.artifacts[0].sha256), path);
  await assert.rejects(validate);
  unlinkSync(path);
  writeFileSync(path, original);
  writeFileSync(join(copy, 'extra'), '');
  await assert.rejects(validate, /layout/);
  unlinkSync(join(copy, 'extra'));
  const dest = await importBundle(copy, repo, signer.cert, spec, now);
  await assert.rejects(importBundle(copy, repo, signer.cert, spec, now));
  assert.equal(
    (await verifyBundle(dest, signer.cert, spec, now)).manifest.releaseId,
    manifest.releaseId,
  );
});
it('computes a viable transition order, accounts for backup space and rejects impossible transitions', () => {
  const old = structuredClone(spec),
    next = structuredClone(manifest);
  for (const part of old.parts) part.requires.forEach((dep) => (dep.max = 2));
  for (const part of next.artifacts) {
    part.abi = 2;
    part.requires.forEach((dep) => {
      dep.max = 2;
      if (part.role === 'main') dep.min = 2;
    });
  }
  const plan = planRelease(next, old);
  assert.equal(plan.order.at(-1), 'main');
  assert.throws(
    () => planRelease(next, { ...old, availableBytes: plan.requiredBytes - 1 }),
    /space/,
  );
  assert.throws(() => planRelease(next, spec), /path/);
  for (const current of [
    { sequence: 1 },
    { epoch: 1 },
    { version: '1.0.1' },
    { channel: 'beta' },
    { domain: 'production' as const },
    { schema: 2 },
    { availableBytes: NaN },
  ])
    assert.throws(() => planRelease(manifest, { ...spec, ...current }));
  for (const patch of [
    { product: 'unknown' },
    { releaseId: '../bad' },
    { data: { ...manifest.data, reversible: false } },
    { artifacts: manifest.artifacts.slice(1) },
  ])
    assert.throws(() => planRelease(Object.assign({}, manifest, patch), spec));
});
it('persists each intent before activation, resumes after every transition and restores actual previous bytes', async () => {
  const store = join(root, 'target');
  let fail = false;
  class Backend extends VirtualSlots {
    override async health(parts: typeof spec.parts) {
      const valid = await super.health(parts);
      if (fail) {
        fail = false;
        return false;
      }
      return valid;
    }
  }
  const open = () =>
    new UpdateJournal(
      store,
      spec,
      () => signer.cert,
      new Backend(join(root, 'slots')),
      () => now,
    );
  async function run(path: string) {
    let op = await open().begin(path);
    const phases = [];
    while (!terminal(op.phase)) {
      phases.push(op.phase);
      const prev = op;
      op = await open().step();
      assert.equal(op.revision, prev.revision + 1);
      assert.equal(op.operationId, prev.operationId);
      assert.ok(phases.length < 40);
    }
    return op;
  }
  await assert.rejects(open().begin(second, manifest), /changed-release/);
  assert.equal(open().snapshot().operation, undefined);
  await open().begin(first);
  open().cancel();
  assert.equal((await run(first)).phase, 'committed');
  await assert.rejects(open().begin(first), /sequence/);
  fail = true;
  assert.equal((await run(second)).phase, 'restored');
  assert.equal(open().snapshot().inventory.sequence, 1);
  await assert.rejects(open().begin(second), /replay/);
  assert.equal(open().snapshot().history.length, 2);
});
it('rejects replacement after staging and requires recovery on a failed rollback', async () => {
  const store = join(root, 'broken');
  class Backend extends VirtualSlots {
    override async rollback() {
      throw new Error('radio unavailable');
    }
  }
  const journal = new UpdateJournal(
    store,
    spec,
    () => signer.cert,
    new Backend(join(root, 'slots-broken')),
    () => now,
  );
  await journal.begin(first);
  while ((await journal.step()).phase !== 'committed')
    assert.notEqual(journal.snapshot().operation?.phase, 'recovery');
  const op = await journal.begin(second);
  await journal.step();
  await journal.step();
  assert.throws(() => journal.cancel(), /too-late/);
  const dir = join(store, 'bundles', op.releaseId + '.hnb');
  const changed = verifyMetadata(
    readFileSync(join(dir, 'manifest.json'), 'utf8'),
    signer.cert,
    'dev',
    now,
  );
  writeFileSync(join(dir, changed.artifacts[0].sha256), 'broken');
  assert.equal((await journal.step()).phase, 'rollback');
  assert.equal((await journal.step()).phase, 'recovery');
  await assert.rejects(journal.begin(second), /recovery/);
});
it('respects pause, rollout and UTC windows crossing midnight', () => {
  const p = {
    automatic: true,
    paused: false,
    startUtcMinute: 1380,
    endUtcMinute: 60,
    rolloutPercent: 10,
  };
  const start = Date.UTC(2026, 11, 13, 23);
  assert.ok(eligible(p, false, 9, start));
  assert.ok(!eligible(p, false, 10, start));
  assert.ok(!eligible(p, false, 9, start + 7200000));
  assert.ok(!eligible({ ...p, paused: true }, true, 0, start));
});
it('rejects unidentified security, wrong revisions, roles and mismatched flash sizes', () => {
  assert.equal(profile('p4-c6-h2').images.length, 3);
  assert.throws(() => profile('p4-c7'));
  assert.throws(() => inspectOutput('Chip is ESP32-C5\nChip is ESP32-S3'), /Conflicting/);
  assert.throws(() => inspectOutput('Secure Boot: Disabled\nSecure Boot: Enabled'), /Conflicting/);
  const bin = Buffer.alloc(256);
  bin[0] = 233;
  bin[12] = 18;
  bin.writeUInt16LE(301, 15);
  bin.writeUInt16LE(399, 17);
  bin.writeUInt32LE(0xabcd5432, 32);
  bin.write('nano-main', 80);
  const info = inspectOutput(
    'Chip is ESP32-P4 (revision v3.2)\nDetected flash size: 32MB\nSecure Boot: Disabled\nFlash Encryption: Disabled',
  );
  assert.equal(checkImage('main-esp32p4', bin, info).min, 301);
  for (const patch of [
    { flash: 16 },
    { revision: null },
    { revision: 300 },
    { secureBoot: 'unknown' },
    { encryption: 'Enabled' },
  ])
    assert.throws(() => checkImage('main-esp32p4', bin, { ...info, ...patch }));
  assert.throws(() => checkImage('recovery-esp32p4', bin, info));
});

it('serves byte ranges and exercises existing Haus host requests against two isolated Nano instances', async (t) => {
  const { fetchHubUpdates, installHubUpdate, fetchHubUpdateOperation } =
    await import('../../packages/host/src/hub/management/updates-ha.ts');
  const { repository, simulatedNano } = await import('./server.ts');
  const { once } = await import('node:events');
  const { setTimeout: wait } = await import('node:timers/promises');
  const listen = async (server: ReturnType<typeof repository>) => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return 'http://127.0.0.1:' + address.port;
  };
  const token = 'a'.repeat(64),
    authorization = 'Bearer ' + token;
  const origin = await listen(repository(first, token, signer.cert));
  assert.equal((await fetch(origin + '/manifest.json')).status, 401);
  const part = manifest.artifacts[0];
  const range = await fetch(origin + '/' + part.sha256, {
    headers: { authorization, range: 'bytes=8172-' },
  });
  assert.equal(range.status, 206);
  assert.deepEqual(
    Buffer.from(await range.arrayBuffer()),
    readFileSync(join(first, part.sha256)).subarray(8172),
  );
  assert.equal((await fetch(origin + '/root.key', { headers: { authorization } })).status, 404);
  const policy = {
    paused: false,
    automatic: false,
    rolloutPercent: 100,
    startUtcMinute: 0,
    endUtcMinute: 0,
  };
  async function instance(name: string, secret: string) {
    const j = new UpdateJournal(
      join(root, name),
      spec,
      () => signer.cert,
      new VirtualSlots(join(root, name + '-slots')),
      Date.now,
    );
    const url = await listen(await simulatedNano(name, first, secret, j, policy));
    const api = async (path: string, init?: { method?: string; body?: unknown }) => {
      const res = await fetch(url + path, {
        method: init?.method,
        headers: { authorization: 'Bearer ' + secret },
        body: init?.body ? JSON.stringify(init.body) : undefined,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    };
    return { api, url };
  }
  const a = await instance('alpha', token),
    b = await instance('beta', 'b'.repeat(64));
  assert.equal((await fetch(b.url + '/api/updates', { headers: { authorization } })).status, 401);
  const item = (await fetchHubUpdates(a.api, true)).items[0];
  assert.equal(item.release?.parts.length, 3);
  assert.equal(item.release?.simulated, true);
  assert.equal((await a.api('/api/devices'))[0].id, 'nano:alpha');
  await assert.rejects(installHubUpdate(b.api, item.id));
  const op = await installHubUpdate(a.api, item.id);
  assert.ok(
    op && typeof op === 'object' && 'operationId' in op && typeof op.operationId === 'string',
  );
  await assert.rejects(installHubUpdate(a.api, item.id));
  const operationId = op.operationId;
  for (let i = 0; i < 80; i++) {
    const state = await fetchHubUpdateOperation(a.api, operationId);
    if (state && typeof state === 'object' && 'phase' in state && state.phase === 'committed')
      break;
    await wait(100);
  }
  const installed = await fetchHubUpdates(a.api);
  assert.equal(installed.availableCount, 0);
  assert.equal(installed.items[0].release?.verified, true);
  assert.equal(installed.items[0].canInstall, false);
  assert.equal((await fetchHubUpdates(b.api)).availableCount, 1);
  assert.equal((await a.api('/api/devices'))[0].firmwareVersion, '1.0.0');
  writeFileSync(join(root, 'alpha-slots', part.role, part.sha256), 'damaged');
  const corrupted = (await fetchHubUpdates(a.api)).items[0];
  assert.equal(corrupted.release?.verified, false);
  assert.equal(corrupted.updateStatus, 'failed');
  assert.equal(corrupted.updateErrorCode, 'active-integrity');
});

it('resumes a verified Dev transfer, shares the cache across compatible clients and rechecks corrupted bytes', async (t) => {
  const { repository } = await import('./server.ts');
  const { pull } = await import('./relay.ts');
  const { once } = await import('node:events');
  const { mkdirSync } = await import('node:fs');
  const cache = join(root, 'cache');
  mkdirSync(cache, { mode: 0o700 });
  const part = manifest.artifacts[0];
  const bytes = readFileSync(join(first, part.sha256));
  writeFileSync(join(cache, part.sha256 + '.partial'), bytes.subarray(0, 4159));
  let downloads = 0;
  const ranges: string[] = [];
  const token = 'd'.repeat(64);
  const server = repository(first, token, signer.cert);
  server.on('request', (req) => {
    if (req.url === '/' + part.sha256) {
      downloads++;
      ranges.push(req.headers.range ?? '');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const opts = {
    cache,
    port: address.port,
    token,
    trust: () => signer.cert,
    current: spec,
    quota: 2000000,
  };
  const receive = (target: string, quota = opts.quota) =>
    pull({ ...opts, quota, destination: join(root, target) });
  await assert.rejects(receive('small', 65536), /cache-quota/);
  const a = await receive('one'),
    b = await receive('two');
  assert.equal(downloads, 1);
  assert.equal(ranges[0], 'bytes=4159-');
  writeFileSync(join(cache, part.sha256), 'corrupt');
  const c = await receive('three');
  assert.equal(downloads, 2);
  for (const dir of [a, b, c]) assert.deepEqual(readFileSync(join(dir, part.sha256)), bytes);
});

it('signs only explicitly selected Hub mappings and binds the target without using SSH', async () => {
  const { publishHub, hubInventory } = await import('../deploy/payload.ts');
  const { readdirSync } = await import('node:fs');
  const config = join(root, 'fixture.json');
  const repo = join(root, 'hub-repo');
  const target = {
    name: 'bench',
    role: 'primary',
    enabled: true,
    ssh: 'unused',
    container: 'test',
    containerAppDir: '/app',
    healthUrl: 'http://127.0.0.1:9999/health',
    backupDir: '/tmp/fixture',
    preservePaths: [],
  };
  writeFileSync(
    config,
    JSON.stringify({
      schemaVersion: 1,
      buildCommands: [],
      targets: [target],
      mappings: [{ localDir: 'packages/core/dist/protocol', containerDir: 'dist/protocol' }],
    }),
  );
  const settings = {
    config,
    repo,
    sequence: 2,
    version: '1.2.3',
    dryRun: false,
    skipBuild: true,
    build: () => {
      throw new Error('no builds');
    },
    sign: () => signer,
  };
  await assert.rejects(publishHub({ ...settings, names: ['absent'] }), /disabled/);
  await publishHub({ ...settings, names: ['bench'] });
  const dir = join(repo, readdirSync(repo)[0]);
  const result = await verifyBundle(dir, signer.cert, hubInventory('bench'), Date.now());
  assert.equal(result.manifest.product, 'hub');
  await assert.rejects(
    verifyBundle(dir, signer.cert, hubInventory('other'), Date.now()),
    /incompatible-target/,
  );
});

it('excludes concurrent update writers and admits the next process after shutdown', async () => {
  const { reserveUpdateWriter } = await import('../../apps/hub/src/storage/updates/writer.ts');
  const db = join(root, 'writer.sqlite');
  const release = await reserveUpdateWriter(db);
  try {
    await assert.rejects(reserveUpdateWriter(db), /locked/);
  } finally {
    await release();
  }
  const next = await reserveUpdateWriter(db);
  await next();
});

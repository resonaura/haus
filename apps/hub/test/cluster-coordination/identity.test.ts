/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ClusterCryptoIdentity } from '../../src/cluster/crypto/identity.js';

it('preserves stored identities and fails closed instead of silently replacing corrupt or mismatched keys', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'haus-trust-preservation-'));
  try {
    const first = ClusterCryptoIdentity.loadOrCreate('hub-preserved', dir);
    const path = join(dir, 'cluster-identity.json');
    const before = await readFile(path);
    expect(ClusterCryptoIdentity.loadOrCreate('hub-preserved', dir).keyFingerprint).toBe(first.keyFingerprint);
    expect(await readFile(path)).toEqual(before);
    await writeFile(path, '{corrupt-fixture');
    expect(() => ClusterCryptoIdentity.loadOrCreate('hub-preserved', dir)).toThrow('cluster_identity');
    expect(await readFile(path, 'utf8')).toBe('{corrupt-fixture');
    await writeFile(path, before);
    expect(() => ClusterCryptoIdentity.loadOrCreate('different-hub', dir)).toThrow('cluster_identity');
    expect(await readFile(path)).toEqual(before);
    const other = ClusterCryptoIdentity.loadOrCreate('fixture-other');
    const mixed = JSON.parse(before.toString()) as Record<string, unknown>;
    mixed.signingPublicKey = other.signingPublicKey;
    await writeFile(path, JSON.stringify(mixed));
    expect(() => ClusterCryptoIdentity.loadOrCreate('hub-preserved', dir)).toThrow('cluster_identity');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  canonical,
  identifier,
  positive,
  type ReleaseInventory,
  type ReleaseManifest,
  type ReleasePart,
} from '../../packages/core/src/protocol/releases.ts';
import { profile, target, checkImage } from '../../firmware/nano/boards/profiles.ts';
import { cache, git } from '../../firmware/nano/tools/sdk.ts';
import { readFileSync } from 'node:fs';
import { checkPart, hashFile } from './bundle.ts';
import { type devSigner, digest } from './trust.ts';

type Signer = ReturnType<typeof devSigner>;
export interface InputPart extends Omit<ReleasePart, 'size' | 'sha256'> {
  source: string;
}
export function nanoInventory(board: string): ReleaseInventory {
  const meta = profile(board);
  const parts = meta.images.map(target);
  const isP4 = board.includes('p4');
  const isWroom = board === 'wroom' || board === 'nano-wroom';
  return {
    product: meta.product,
    domain: 'dev',
    channel: 'dev',
    target: {
      board,
      os: 'esp-idf',
      arch: isP4 ? 'riscv32' : 'xtensa',
      runtime: 'idf-5.5.4',
      protocol: 1,
    },
    sequence: 0,
    version: '0.0.0',
    epoch: 0,
    schema: 1,
    dependencies: [],
    availableBytes: isP4 ? 12 * 1024 ** 2 : isWroom ? 2 * 1024 ** 2 : 5 * 1024 ** 2,
    backupBytes: isWroom ? 64 * 1024 : 512 * 1024,
    recoveryBytes: isWroom ? 64 * 1024 : 512 * 1024,
    parts: parts.map((part) => ({
      role: part.role,
      hardware: part.chip,
      abi: 1,
      securityVersion: 0,
      requires: parts
        .filter((p) => p.role !== part.role)
        .map((p) => ({ role: p.role, min: 1, max: 1 })),
      size: 0,
      sha256: '',
    })),
  };
}

export function nanoInputs(board: string) {
  const spec = nanoInventory(board);
  const parts = profile(board).images.map((name, i) => {
    const model = target(name);
    const path = join(cache, 'nano-' + name);
    const source = 'build/nano-' + model.role + '.bin';
    const meta = JSON.parse(readFileSync(join(path, 'build.json'), 'utf8'));
    const image = readFileSync(join(path, source));
    checkImage(name, image);
    if (
      meta.name !== name ||
      meta.files[source] !== digest(image) ||
      meta.commit !== git('rev-parse', 'HEAD')
    )
      throw new Error('stale-build');
    const { role, hardware, abi, requires, securityVersion } = spec.parts[i];
    return {
      role,
      hardware,
      abi,
      requires,
      securityVersion,
      source: join(path, source),
      expected: meta.files[source] as string,
    };
  });
  return { spec, parts };
}

export async function publish(
  dir: string,
  signer: Signer,
  spec: ReleaseInventory,
  parts: (InputPart & { expected?: string })[],
  sequence: number,
  version: string,
  now: number,
  notes: string,
  dependencies: unknown,
  oci: ReleaseManifest['oci'] = null,
) {
  positive(sequence);
  identifier(version);
  const buildId = randomUUID(),
    releaseId = spec.product + '-' + buildId;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(dir, '.partial-'));
  try {
    const images: ReleasePart[] = [];
    for (const { source, expected, ...part } of parts) {
      identifier(part.role);
      const temp = join(scratch, 'input-' + part.role);
      const result = await hashFile(source, 512 * 1024 ** 2, temp);
      if (expected && result.sha256 !== expected) throw new Error('build-substitution');
      await rename(temp, join(scratch, result.sha256));
      images.push({ ...part, ...result });
    }
    const sbom = canonical({
      schema: 'haus.dev.inventory.v1',
      components: dependencies,
      artifacts: images,
    });
    if (Buffer.byteLength(sbom) > 1024 ** 2) throw new Error('inventory-size');
    await writeFile(join(scratch, 'sbom.json'), sbom, { flag: 'wx', flush: true, mode: 0o600 });
    const m: Omit<ReleaseManifest, 'artifacts'> = {
      schema: 'haus.release.v1',
      product: spec.product,
      domain: 'dev',
      channel: spec.channel,
      releaseId,
      buildId,
      sequence,
      version,
      commit: git('rev-parse', 'HEAD'),
      dirty: Boolean(git('status', '--porcelain')),
      timestamp: now,
      expires: Math.min(now + 7 * 86400000, signer.cert.grant.expires),
      keyGeneration: signer.cert.grant.generation,
      target: spec.target,
      minimumSequence: 0,
      epoch: spec.epoch,
      data: { min: spec.schema, max: spec.schema, next: spec.schema, reversible: true },
      dependencies: spec.dependencies,
      oci,
      requiredBytes: images.reduce((sum, p) => sum + p.size, 0) + Buffer.byteLength(sbom) + 65536,
      changelog: notes,
      sbomSha256: digest(sbom),
    };
    const raw = signer.signRelease(m, images);
    await writeFile(join(scratch, 'manifest.json'), raw, { flag: 'wx', flush: true, mode: 0o600 });
    for (const part of images) await checkPart(scratch, part);
    const destination = join(dir, releaseId + '.hnb');
    await rename(scratch, destination);
    return destination;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

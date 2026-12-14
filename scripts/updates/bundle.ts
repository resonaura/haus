/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  lstat,
  open,
  opendir,
  mkdir,
  writeFile,
  rename,
  mkdtemp,
  rm,
  realpath,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  planRelease,
  type ReleaseInventory,
  type ReleasePart,
} from '../../packages/core/src/protocol/releases.ts';
import { readSmall, verifyMetadata, type Enrollment } from './trust.ts';

// The offline format is a flat directory. Never extract a downloaded archive.
export async function hashFile(path: string, limit: number, copy?: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size <= 0 || info.size > limit)
      throw new Error('artifact-size-or-type');
    const out = copy ? await open(copy, 'wx', 0o600) : undefined;
    try {
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of file.createReadStream({
        autoClose: false,
        end: info.size - 1,
        highWaterMark: 65536,
      })) {
        size += chunk.length;
        hash.update(chunk);
        if (out) await out.writeFile(chunk);
      }
      if (size !== info.size || (await file.stat()).size !== size)
        throw new Error('artifact-size-changed');
      await out?.sync();
      return { size, sha256: hash.digest('hex') };
    } finally {
      await out?.close();
    }
  } finally {
    await file.close();
  }
}

export async function checkPart(dir: string, part: ReleasePart, copy?: string) {
  if (!/^[a-f0-9]{64}$/.test(part.sha256)) throw new Error('artifact-name');
  const result = await hashFile(join(dir, part.sha256), part.size, copy);
  if (result.sha256 !== part.sha256 || result.size !== part.size)
    throw new Error('artifact-integrity');
}

export async function verifyBundle(
  dir: string,
  trust: Enrollment,
  current: ReleaseInventory,
  now: number,
  stage?: string,
) {
  if (!(await lstat(dir)).isDirectory() || (await realpath(dir)) !== resolve(dir))
    throw new Error('unsafe-bundle-path');
  const raw = readSmall(join(dir, 'manifest.json'));
  const manifest = verifyMetadata(raw, trust, current.domain, now);
  const plan = planRelease(manifest, current);
  const names = new Set(['manifest.json', 'sbom.json', ...manifest.artifacts.map((p) => p.sha256)]);
  for await (const entry of await opendir(dir)) {
    if (!entry.isFile() || !names.delete(entry.name)) throw new Error('bundle-layout');
  }
  if (names.size) throw new Error('bundle-layout');
  if (
    (await hashFile(join(dir, 'sbom.json'), 1024 ** 2, stage && join(stage, 'sbom.json')))
      .sha256 !== manifest.sbomSha256
  )
    throw new Error('sbom-integrity');
  const copied = new Set<string>();
  for (const part of manifest.artifacts) {
    const copy = stage && !copied.has(part.sha256) ? join(stage, part.sha256) : undefined;
    await checkPart(dir, part, copy);
    copied.add(part.sha256);
  }
  if (stage)
    await writeFile(join(stage, 'manifest.json'), raw, { flag: 'wx', flush: true, mode: 0o600 });
  return { manifest, ...plan };
}

export async function importBundle(
  source: string,
  repository: string,
  trust: Enrollment,
  current: ReleaseInventory,
  now: number,
) {
  await mkdir(repository, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(repository, '.partial-'));
  try {
    const report = await verifyBundle(source, trust, current, now, scratch);
    const dest = join(repository, report.manifest.releaseId + '.hnb');
    await verifyBundle(scratch, trust, current, now);
    // rename cannot replace a non-empty directory. Never reuse an immutable release ID.
    await rename(scratch, dest);
    return dest;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

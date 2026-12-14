/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { constants, lstatSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdtemp,
  open,
  opendir,
  rename,
  rm,
  statfs,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { reserveUpdateWriter } from '../../apps/hub/src/storage/updates/writer.ts';
import {
  positive,
  planRelease,
  type ReleaseInventory,
} from '../../packages/core/src/protocol/releases.ts';
import { hashFile, verifyBundle } from './bundle.ts';
import { privateDirectory, verifyMetadata, type Enrollment } from './trust.ts';

interface FileSpec {
  name: string;
  digest: string;
  size?: number;
  limit: number;
}
interface Pull {
  port: number;
  token: string;
  current: ReleaseInventory;
  trust: () => Enrollment;
  cache: string;
  destination: string;
  quota: number;
}

async function download(
  options: Pull,
  name: string,
  max: number,
  offset: number,
  sink: (chunk: Uint8Array) => Promise<void>,
) {
  const response = await fetch('http://127.0.0.1:' + options.port + '/' + name, {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(60000),
    headers: {
      'Accept-Encoding': 'identity',
      Authorization: 'Bearer ' + options.token,
      ...(offset ? { Range: 'bytes=' + offset + '-' } : {}),
    },
  });
  const length = Number(response.headers.get('content-length'));
  const total = offset + length;
  if (
    response.status !== (offset ? 206 : 200) ||
    !response.body ||
    response.headers.has('content-encoding') ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    total > max ||
    (offset &&
      response.headers.get('content-range') !== 'bytes ' + offset + '-' + (total - 1) + '/' + total)
  ) {
    await response.body?.cancel();
    throw new Error('invalid-range-or-size');
  }
  const reader = response.body.getReader();
  let remaining = length;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      remaining -= value.byteLength;
      if (remaining < 0) throw new Error('oversized-transfer');
      await sink(value);
    }
    if (remaining) throw new Error('short-transfer');
  } finally {
    await reader.cancel();
  }
}

async function cached(options: Pull, part: FileSpec) {
  const path = join(options.cache, part.digest);
  const partial = path + '.partial';
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info) {
    if (!info.isFile() || info.nlink !== 1) throw new Error('unsafe-cache');
    if (info.size && info.size <= part.limit) {
      const actual = await hashFile(path, part.limit);
      if (actual.sha256 === part.digest && (part.size === undefined || part.size === actual.size))
        return path;
    }
    await unlink(path);
  }
  // The manifest is authenticated on every run. A partial is keyed only by its
  // signed hash and can never become a cache hit without full revalidation.
  const file = await open(
    partial,
    constants.O_APPEND |
      constants.O_CREAT |
      constants.O_WRONLY |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o600,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > part.limit)
      throw new Error('unsafe-partial');
    if (!part.size) await file.truncate(0);
    const offset = part.size ? stat.size : 0;
    if (offset !== part.size)
      await download(options, part.name, part.limit, offset, (chunk) => file.writeFile(chunk));
    await file.sync();
  } finally {
    await file.close();
  }
  const check = await hashFile(partial, part.limit);
  if (check.sha256 !== part.digest || (part.size !== undefined && check.size !== part.size)) {
    await unlink(partial);
    throw new Error('relay-integrity');
  }
  await rename(partial, path);
  return path;
}

async function reserve(options: Pull, files: FileSpec[]) {
  const pins = new Set(files.map((part) => part.digest));
  let bytes = files.reduce((sum, p) => sum + p.limit, 0);
  if (bytes > options.quota) throw new Error('cache-quota');
  const stale: { path: string; size: number; mtime: number }[] = [];
  for await (const entry of await opendir(options.cache)) {
    if (!/^[a-f0-9]{64}(\.partial)?$/.test(entry.name) || pins.has(entry.name.slice(0, 64)))
      continue;
    const path = join(options.cache, entry.name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('unsafe-cache');
    bytes += stat.size;
    stale.push({ path, size: stat.size, mtime: stat.mtimeMs });
  }
  for (const entry of stale.sort((a, b) => a.mtime - b.mtime)) {
    if (
      bytes <= options.quota &&
      (!entry.path.endsWith('.partial') || entry.mtime > Date.now() - 86400000)
    )
      continue;
    await unlink(entry.path);
    bytes -= entry.size;
  }
}

// Read-only loopback repository. The token only permits reading this release.
// Imported bundles remain isolated from the mutable cache and journal.
export async function pull(options: Pull) {
  positive(options.port);
  positive(options.quota);
  if (options.port > 65535 || !/[a-f0-9]{64}/.test(options.token) || options.token.length !== 64)
    throw new Error('invalid-origin');
  privateDirectory(options.cache);
  privateDirectory(options.destination);
  const chunks: Buffer[] = [];
  await download(options, 'manifest.json', 65536, 0, async (chunk) => {
    chunks.push(Buffer.from(chunk));
  });
  const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    Buffer.concat(chunks),
  );
  const m = verifyMetadata(raw, options.trust(), options.current.domain, Date.now());
  const plan = planRelease(m, options.current);
  const release = await reserveUpdateWriter(join(options.cache, 'cache.sqlite'));
  try {
    const files: FileSpec[] = [{ name: 'sbom.json', digest: m.sbomSha256, limit: 1024 ** 2 }];
    for (const p of m.artifacts) {
      if (!files.some((f) => f.name === p.sha256))
        files.push({ name: p.sha256, digest: p.sha256, size: p.size, limit: p.size });
    }
    const disk = await statfs(options.destination);
    if (disk.bavail * disk.bsize < 2 * plan.requiredBytes + 1024 ** 2) throw new Error('disk-full');
    await reserve(options, files);
    const stage = await mkdtemp(join(options.destination, '.partial-'));
    try {
      await writeFile(join(stage, 'manifest.json'), raw, { mode: 0o600, flag: 'wx', flush: true });
      for (const p of files)
        await copyFile(await cached(options, p), join(stage, p.name), constants.COPYFILE_EXCL);
      await verifyBundle(stage, options.trust(), options.current, Date.now());
      const target = join(options.destination, m.releaseId + '.hnb');
      await rename(stage, target);
      return target;
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  } finally {
    await release();
  }
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createHash, randomBytes } from 'node:crypto';
import { constants, closeSync, fsyncSync, openSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import {
  exact,
  identifier,
  parseCanonical,
  positive,
  type ReleaseManifest,
  type ReleasePart,
} from '../../packages/core/src/protocol/releases.ts';
import { checkPart, hashFile } from '../updates/bundle.ts';
import { digest, persist, privateDirectory, readSmall } from '../updates/trust.ts';
import type { StagedRelease } from './types.ts';

const MAX_WORKSPACE_FILES = 20_000;
const MAX_WORKSPACE_BYTES = 500 * 1024 ** 2;
const MAX_HEADER_BYTES = 4096;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9@_+-][a-zA-Z0-9@_.+-]*$/;

function assertSafeRelativePath(relPath: string): void {
  if (!relPath || relPath.startsWith('/') || relPath.endsWith('/') || relPath.includes('\0'))
    throw new Error('unsafe-workspace-path');
  const parts = relPath.split('/');
  if (parts.length > 32) throw new Error('unsafe-workspace-path');
  for (const part of parts) {
    if (part === '.' || part === '..' || !SAFE_SEGMENT_RE.test(part))
      throw new Error('unsafe-workspace-path');
  }
}

async function fsyncPath(path: string): Promise<void> {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export interface SystemdUnitSummary {
  readonly type: string;
  readonly workingDirectory: string;
  readonly execStart: string;
  readonly noNewPrivileges: boolean;
  readonly timeoutStopSec: number;
}

export function parseHubServiceUnit(content: string): SystemdUnitSummary {
  const directives = new Map<string, string>();
  let section = '';
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1);
      continue;
    }
    if (section !== 'Service') continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    directives.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  const type = directives.get('Type') ?? '';
  const workingDirectory = directives.get('WorkingDirectory') ?? '';
  const execStart = directives.get('ExecStart') ?? '';
  const noNewPrivileges = directives.get('NoNewPrivileges') === 'true';
  const timeoutStopSec = Number(directives.get('TimeoutStopSec') ?? '0');
  if (
    type !== 'simple' ||
    !workingDirectory.startsWith('/') ||
    workingDirectory.includes('..') ||
    !execStart.startsWith('/') ||
    execStart.includes('..') ||
    !noNewPrivileges ||
    !Number.isFinite(timeoutStopSec) ||
    timeoutStopSec < 5
  ) {
    throw new Error('invalid-systemd-unit');
  }
  return { type, workingDirectory, execStart, noNewPrivileges, timeoutStopSec };
}

async function ensureDirectoryNoSymlinks(rootDir: string, relDir: string): Promise<string> {
  let cursor = rootDir;
  if (!relDir || relDir === '.') return cursor;
  for (const segment of relDir.split('/')) {
    cursor = join(cursor, segment);
    const existing = await lstat(cursor).catch(() => undefined);
    if (!existing) {
      await mkdir(cursor, { mode: 0o700 });
    } else if (!existing.isDirectory() || existing.isSymbolicLink()) {
      throw new Error('unsafe-workspace-symlink');
    }
  }
  return cursor;
}

export async function unpackWorkspaceArtifact(
  bundleDir: string,
  part: ReleasePart,
  destDir: string,
): Promise<{ readonly fileCount: number; readonly totalBytes: number }> {
  await checkPart(bundleDir, part);
  const artifactPath = join(bundleDir, part.sha256);
  const fd = await open(artifactPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let buf: Buffer;
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== part.size)
      throw new Error('artifact-size-or-type');
    if (stat.size > MAX_WORKSPACE_BYTES) throw new Error('workspace-bomb');
    buf = await fd.readFile();
  } finally {
    await fd.close();
  }
  if (buf.length !== part.size || digest(buf) !== part.sha256)
    throw new Error('artifact-integrity');

  const seenPaths = new Set<string>();
  let offset = 0;
  let totalBytes = 0;

  while (offset < buf.length) {
    if (seenPaths.size >= MAX_WORKSPACE_FILES) throw new Error('workspace-file-limit');
    const nl = buf.indexOf(0x0a, offset);
    if (nl < 0 || nl - offset > MAX_HEADER_BYTES) throw new Error('invalid-workspace-header');
    const headerRaw = buf.subarray(offset, nl).toString('utf8');
    const parsed = parseCanonical(headerRaw);
    exact(parsed, 'path bytes sha256');
    if (typeof parsed.path !== 'string' || typeof parsed.sha256 !== 'string')
      throw new Error('invalid-workspace-header');
    positive(parsed.bytes, 0);
    if (!/^[a-f0-9]{64}$/.test(parsed.sha256)) throw new Error('invalid-workspace-header');
    assertSafeRelativePath(parsed.path);
    if (seenPaths.has(parsed.path)) throw new Error('duplicate-workspace-path');
    seenPaths.add(parsed.path);

    const start = nl + 1;
    const end = start + parsed.bytes;
    if (end > buf.length) throw new Error('truncated-workspace-entry');
    totalBytes += parsed.bytes;
    if (totalBytes > MAX_WORKSPACE_BYTES) throw new Error('workspace-bomb');

    const content = buf.subarray(start, end);
    if (digest(content) !== parsed.sha256) throw new Error('workspace-entry-integrity');

    const parentRel = dirname(parsed.path);
    const parentAbs = await ensureDirectoryNoSymlinks(destDir, parentRel === '.' ? '' : parentRel);
    const targetPath = join(parentAbs, parsed.path.slice(parsed.path.lastIndexOf('/') + 1));
    if (relative(destDir, targetPath).startsWith('..')) throw new Error('unsafe-workspace-path');
    await writeFile(targetPath, content, { flag: 'wx', mode: 0o600, flush: true });
    offset = end;
  }

  if (seenPaths.size === 0) throw new Error('empty-workspace-payload');
  return { fileCount: seenPaths.size, totalBytes };
}

export async function verifyStagedDependencies(
  stageDir: string,
  manifest: ReleaseManifest,
  entrypoint: string,
  hostRuntime?: string,
  hostDependencies?: Readonly<Record<string, string>>,
): Promise<{ readonly entrypointSha256: string }> {
  assertSafeRelativePath(entrypoint);
  const expectedRuntime = manifest.target.runtime;
  const nodeMatch = /^node-(\d+)$/.exec(expectedRuntime);
  const actualRuntime = hostRuntime ?? 'node-' + process.versions.node.split('.')[0];
  if (nodeMatch) {
    const actualMatch = /^node-(\d+)$/.exec(actualRuntime);
    if (!actualMatch || Number(actualMatch[1]) < Number(nodeMatch[1]))
      throw new Error('incompatible-node-runtime');
  } else if (actualRuntime !== expectedRuntime) {
    throw new Error('incompatible-runtime');
  }

  for (const dep of manifest.dependencies) {
    if (!hostDependencies || hostDependencies[dep.id] !== dep.version)
      throw new Error('missing-dependency:' + dep.id);
  }

  const entryAbs = join(stageDir, entrypoint);
  const realStage = await realpath(stageDir);
  const realEntry = await realpath(entryAbs).catch(() => {
    throw new Error('missing-entrypoint');
  });
  if (relative(realStage, realEntry).startsWith('..')) throw new Error('unsafe-entrypoint');
  const entryStat = await lstat(entryAbs);
  if (!entryStat.isFile() || entryStat.isSymbolicLink() || entryStat.nlink !== 1)
    throw new Error('invalid-entrypoint');
  const { sha256 } = await hashFile(entryAbs, MAX_WORKSPACE_BYTES);
  return { entrypointSha256: sha256 };
}

export async function stageWorkspaceRelease(options: {
  readonly rootDir: string;
  readonly bundleDir: string;
  readonly manifest: ReleaseManifest;
  readonly entrypoint: string;
  readonly hostRuntime?: string;
  readonly hostDependencies?: Readonly<Record<string, string>>;
}): Promise<StagedRelease> {
  const { rootDir, bundleDir, manifest, entrypoint, hostRuntime, hostDependencies } = options;
  identifier(manifest.releaseId);
  const part = manifest.artifacts.find((a) => a.role === 'workspace');
  if (!part) throw new Error('missing-workspace-part');

  const versionsDir = join(rootDir, 'versions');
  privateDirectory(versionsDir);
  const finalDir = join(versionsDir, manifest.releaseId);
  const existing = await lstat(finalDir).catch(() => undefined);
  if (existing) {
    const verified = await verifyVersionDirectory(finalDir, manifest.releaseId);
    if (
      verified.buildId === manifest.buildId &&
      verified.partSha256 === part.sha256 &&
      verified.entrypoint === entrypoint
    )
      return verified;
    throw new Error('immutable-version-collision');
  }

  const stageDir = await mkdtemp(join(versionsDir, '.stage-'));
  try {
    await unpackWorkspaceArtifact(bundleDir, part, stageDir);
    const { entrypointSha256 } = await verifyStagedDependencies(
      stageDir,
      manifest,
      entrypoint,
      hostRuntime,
      hostDependencies,
    );
    const marker: StagedRelease = {
      releaseId: manifest.releaseId,
      buildId: manifest.buildId,
      version: manifest.version,
      sequence: manifest.sequence,
      domain: manifest.domain,
      dir: finalDir,
      entrypoint,
      entrypointSha256,
      partSha256: part.sha256,
      schema: manifest.data.next,
      reversible: manifest.data.reversible,
    };
    persist(join(stageDir, '.release.json'), marker);
    await rename(stageDir, finalDir);
    await fsyncPath(versionsDir);
    return marker;
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true });
    throw error;
  }
}

export async function verifyVersionDirectory(
  versionDir: string,
  expectedReleaseId?: string,
): Promise<StagedRelease> {
  const stat = await lstat(versionDir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('invalid-version-dir');
  const raw = readSmall(join(versionDir, '.release.json'), true);
  const doc = parseCanonical(raw);
  exact(
    doc,
    'releaseId buildId version sequence domain dir entrypoint entrypointSha256 partSha256 schema reversible',
  );
  if (
    typeof doc.releaseId !== 'string' ||
    typeof doc.buildId !== 'string' ||
    typeof doc.version !== 'string' ||
    typeof doc.dir !== 'string' ||
    typeof doc.entrypoint !== 'string' ||
    typeof doc.entrypointSha256 !== 'string' ||
    typeof doc.partSha256 !== 'string' ||
    (doc.domain !== 'dev' && doc.domain !== 'production') ||
    typeof doc.reversible !== 'boolean'
  ) {
    throw new Error('invalid-release-marker');
  }
  positive(doc.sequence);
  positive(doc.schema);
  if (expectedReleaseId && doc.releaseId !== expectedReleaseId)
    throw new Error('release-marker-mismatch');
  const entryAbs = join(versionDir, doc.entrypoint);
  const entryBytes = await readFile(entryAbs);
  const actualSha = createHash('sha256').update(entryBytes).digest('hex');
  if (actualSha !== doc.entrypointSha256) throw new Error('entrypoint-tampered');
  return {
    releaseId: doc.releaseId,
    buildId: doc.buildId,
    version: doc.version,
    sequence: doc.sequence,
    domain: doc.domain,
    dir: resolve(versionDir),
    entrypoint: doc.entrypoint,
    entrypointSha256: doc.entrypointSha256,
    partSha256: doc.partSha256,
    schema: doc.schema,
    reversible: doc.reversible,
  };
}

export async function atomicSwitchCurrent(rootDir: string, versionDir: string): Promise<void> {
  const versionsDir = await realpath(join(rootDir, 'versions'));
  const targetReal = await realpath(versionDir);
  const rel = relative(versionsDir, targetReal);
  if (!rel || rel.startsWith('..') || rel.includes('/'))
    throw new Error('switch-target-outside-versions');
  const tempLink = join(rootDir, '.current.' + randomBytes(8).toString('hex'));
  const finalLink = join(rootDir, 'current');
  await symlink(join('versions', rel), tempLink);
  try {
    await rename(tempLink, finalLink);
    await fsyncPath(rootDir);
  } catch (error) {
    await rm(tempLink, { force: true });
    throw error;
  }
}

export async function readActivePointer(rootDir: string): Promise<StagedRelease | undefined> {
  const linkPath = join(rootDir, 'current');
  const linkStat = await lstat(linkPath).catch(() => undefined);
  if (!linkStat) return undefined;
  if (!linkStat.isSymbolicLink()) throw new Error('current-pointer-not-symlink');
  const targetRel = await readlink(linkPath);
  const resolved = resolve(rootDir, targetRel);
  const versionsDir = await realpath(join(rootDir, 'versions'));
  const resolvedReal = await realpath(resolved);
  if (relative(versionsDir, resolvedReal).startsWith('..'))
    throw new Error('current-pointer-escaped');
  return verifyVersionDirectory(resolvedReal);
}

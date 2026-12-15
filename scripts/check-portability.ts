/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/**
 * Build portability check (Phase 78 §55.2). Every tracked file must check out and build on
 * macOS, Windows and Linux hosts, case-sensitive or not: no case-colliding or Windows-invalid
 * paths, no symlinks, no owner-specific home paths outside docs and tests, and package scripts
 * that do not depend on a POSIX shell.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

/** Leaves room for a CI checkout prefix such as `D:\a\haus\haus\` under the Windows 260 limit. */
const MAX_PATH_LENGTH = 200;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const INVALID_CHARACTERS = /[<>:"|?*\\]/;
const hasControlCharacter = (text: string) => [...text].some((char) => char.charCodeAt(0) < 32);
const OWNER_HOME = /\/Users\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\\\?Users\\\\?[A-Za-z0-9._-]+\\/;
/** Commands that `cmd.exe` lacks or runs differently; package scripts use Node instead. */
const POSIX_SCRIPT =
  /(^|&&|\|\||;)\s*(rm|cp|mv|mkdir|cat|chmod|ln|touch|sed|awk|grep|find|which|export)\s|(^|&&|\|\||;)\s*[A-Z_][A-Z0-9_]*=\S*\s|\$\(|`/;

interface TrackedFile {
  readonly path: string;
  readonly mode: string;
}

function trackedFiles(): TrackedFile[] {
  const result = spawnSync('git', ['ls-files', '-s', '-z'], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf('\t');
      return { mode: line.slice(0, line.indexOf(' ')), path: line.slice(tab + 1) };
    });
}

function pathProblems(files: readonly TrackedFile[]): string[] {
  const problems: string[] = [];
  const folded = new Map<string, string>();
  for (const { path, mode } of files) {
    if (mode === '120000') problems.push(`[SYMLINK] ${path}: Windows checkouts turn it into text`);
    if (path.length > MAX_PATH_LENGTH)
      problems.push(`[PATH LENGTH] ${path}: ${path.length} characters (limit ${MAX_PATH_LENGTH})`);
    for (const part of path.split('/')) {
      const stem = part.replace(/\..*$/, '');
      if (RESERVED.test(stem)) problems.push(`[RESERVED NAME] ${path}: '${part}' on Windows`);
      if (INVALID_CHARACTERS.test(part) || hasControlCharacter(part))
        problems.push(`[INVALID CHARACTER] ${path}`);
      if (/[. ]$/.test(part)) problems.push(`[TRAILING DOT OR SPACE] ${path}`);
    }
    // Directories collide too: compare every prefix.
    const parts = path.split('/');
    for (let index = 1; index <= parts.length; index += 1) {
      const prefix = parts.slice(0, index).join('/');
      const key = prefix.toLowerCase();
      const seen = folded.get(key);
      if (seen === undefined) folded.set(key, prefix);
      else if (seen !== prefix)
        problems.push(`[CASE COLLISION] ${prefix} and ${seen} on a case-insensitive filesystem`);
    }
  }
  return [...new Set(problems)];
}

/** Docs, tests and agent tooling may quote example home paths; build inputs may not. */
function checkedForHomePaths(path: string): boolean {
  if (/\.(md|png|jpe?g|gif|webp|ico|icns|svg|woff2?|ttf|otf|zip|gz|bin|wasm)$/i.test(path))
    return false;
  if (path.startsWith('docs/') || path.startsWith('.claude/') || path === 'pnpm-lock.yaml')
    return false;
  return !/(^|\/)(test|tests|__tests__|fixtures)\/|\.test\.[cm]?[jt]sx?$/.test(path);
}

function contentProblems(files: readonly TrackedFile[]): string[] {
  const problems: string[] = [];
  for (const { path, mode } of files) {
    if (mode === '120000' || mode === '160000' || !checkedForHomePaths(path)) continue;
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      // A tracked file missing from the work tree (sparse checkout, pending delete) has no content.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    if (text.includes('\u0000')) continue;
    const match = OWNER_HOME.exec(text);
    if (match) problems.push(`[OWNER HOME PATH] ${path}: '${match[0]}' ties the build to one host`);
    if (posix.basename(path) === 'package.json') problems.push(...scriptProblems(path, text));
  }
  return problems;
}

function scriptProblems(path: string, text: string): string[] {
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch {
    return [`[INVALID JSON] ${path}`];
  }
  const scripts =
    typeof manifest === 'object' && manifest !== null
      ? Reflect.get(manifest, 'scripts')
      : undefined;
  if (typeof scripts !== 'object' || scripts === null) return [];
  const problems: string[] = [];
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command === 'string' && POSIX_SCRIPT.test(command))
      problems.push(`[POSIX SCRIPT] ${path} scripts.${name}: needs a POSIX shell; use node`);
  }
  return problems;
}

const files = trackedFiles();
const problems = [...pathProblems(files), ...contentProblems(files)];
if (problems.length > 0) {
  console.error('Build portability violations:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`Build portability passed (${files.length} tracked files).`);

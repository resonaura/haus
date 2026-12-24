/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Builds the C ABI of the native core (plain, with ASan/UBSan, and in the compact layout), then
 * compiles every fixture in `firmware/nano/fixtures` against it and runs it.
 *
 *   node firmware/nano/tools/fixtures.ts [name…]
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
const libraries = {
  plain: [],
  sanitize: ['--sanitize'],
  compact: ['-DHAUS_EMBEDDED_COMPACT'],
} as const;

interface Fixture {
  readonly name: string;
  /** The file, when it is not the name. */
  readonly source?: string;
  readonly library?: keyof typeof libraries;
  readonly flags?: readonly string[];
  readonly more?: readonly string[];
  readonly links?: readonly string[];
}

const compact = { library: 'compact', flags: ['-DHAUS_EMBEDDED_COMPACT'] } as const;
const fixtures: readonly Fixture[] = [
  { name: 'health' },
  { name: 'storage' },
  { name: 'automation' },
  { name: 'automation-compact', source: 'automation', ...compact },
  { name: 'embedded' },
  { name: 'admission' },
  { name: 'protocols_e2e', links: ['-lssl', '-lcrypto'] },
  {
    name: 'hap_matter_e2e',
    more: ['firmware/nano/components/net/matter.c'],
    links: ['-lcrypto'],
  },
  { name: 'reliability_security' },
  { name: 'reliability_security-compact', source: 'reliability_security', ...compact },
  { name: 'integrations_e2e', flags: ['-DHAUS_DRV_ALL=1'], links: ['-lcrypto'] },
  {
    name: 'scheduler_recovery_chaos',
    library: 'sanitize',
    flags: ['-fsanitize=address,undefined', '-O2'],
  },
];

/** Where a host keeps OpenSSL, when that is not a place the compiler knows. */
function openssl(option: '--cflags' | '--libs-only-L'): string[] {
  const found = spawnSync('pkg-config', [option, 'libssl'], { encoding: 'utf8' });
  return found.status === 0 ? found.stdout.split(/\s+/).filter(Boolean) : [];
}

function run(command: string, args: readonly string[]): void {
  const { status, signal } = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (status !== 0) throw new Error(`${command} ended with ${signal ?? status}`);
}

const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !fixtures.some((fixture) => fixture.name === name));
if (unknown.length > 0) throw new Error(`There is no fixture called ${unknown.join(', ')}.`);
const chosen = fixtures.filter(({ name }) => wanted.length === 0 || wanted.includes(name));

const out = mkdtempSync(join(tmpdir(), 'haus-fixtures-'));
const archive = (library: keyof typeof libraries) => join(out, library, 'libhaus.a');
try {
  for (const library of new Set(chosen.map((fixture) => fixture.library ?? 'plain')))
    run('node', ['packages/native/tools/lib.ts', archive(library), ...libraries[library]]);

  const warnings = ['-Wall', '-Wextra', '-Werror', '-std=c11', '-pthread'];
  const includes = [
    'firmware/nano/components',
    'firmware/nano/generated',
    'packages/native/include',
    'packages/native/generated',
  ].map((path) => `-I${path}`);
  for (const {
    name,
    source = name,
    library = 'plain',
    flags = [],
    more = [],
    links = [],
  } of chosen) {
    const program = join(out, name);
    run('cc', [
      ...warnings,
      ...flags,
      ...includes,
      ...openssl('--cflags'),
      ...more,
      `firmware/nano/fixtures/${source}.c`,
      archive(library),
      ...openssl('--libs-only-L'),
      ...links,
      '-o',
      program,
    ]);
    run(program, []);
  }
  console.log(`${chosen.length} fixtures passed`);
} finally {
  rmSync(out, { recursive: true, force: true });
}

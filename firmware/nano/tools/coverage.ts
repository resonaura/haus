/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Firmware CI coverage (Phase 78 §55.4): inventory every firmware artifact the repository can
 * build or test and fail when a GitHub workflow does not build or run it. New targets, fixtures,
 * experiment profiles, ESPHome configs and native tests therefore cannot land without CI.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { boards, firmwareTargets, profile } from '../boards/profiles.ts';

const root = resolve(import.meta.dirname, '../../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const workflowDir = '.github/workflows';
const workflows = readdirSync(resolve(root, workflowDir))
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => ({ file, text: read(`${workflowDir}/${file}`) }));

interface Item {
  readonly kind: string;
  readonly name: string;
  readonly covered: string[];
}

const items: Item[] = [];
const add = (kind: string, name: string, covered: (text: string) => boolean) =>
  items.push({
    kind,
    name,
    covered: workflows.filter(({ text }) => covered(text)).map(({ file }) => file),
  });
const word = (token: string) =>
  new RegExp(`(?<![\\w.-])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);

// 1. ESP-IDF images: built directly or through a board bundle.
for (const name of firmwareTargets) {
  add('esp-idf image', name, (text) => {
    if (word(`cli.ts build ${name}`).test(text)) return true;
    return [...text.matchAll(/cli\.ts bundle ([\w-]+)/g)].some(([, board]) => {
      try {
        return profile(board!).images.includes(name);
      } catch {
        return false;
      }
    });
  });
}

// 2. Host fixtures compiled and run on the build machine.
// `fixtures.ts` without a name runs every one it lists.
const inTool = new Set(
  [...read('firmware/nano/tools/fixtures.ts').matchAll(/\b(?:name|source): '([^']+)'/g)].map(
    ([, name]) => name,
  ),
);
for (const file of readdirSync(resolve(root, 'firmware/nano/fixtures')).filter((f) =>
  f.endsWith('.c'),
))
  add(
    'host fixture',
    file,
    (text) =>
      text.includes(`firmware/nano/fixtures/${file}`) ||
      (/tools\/fixtures\.ts\s*$/m.test(text) && inTool.has(file.replace(/\.c$/, ''))),
  );

// 3. Experiment harness profiles, parsed from each script's usage line.
function usage(script: string): string[][] {
  const line = /usage: \S+ ([^}\n]+)/.exec(read(script))?.[1] ?? '';
  return line
    .trim()
    .split(/\s+/)
    .map((group) => group.split('|'));
}
const matterScript = 'firmware/nano/experiments/matter/build-matter-exp.sh';
for (const name of usage(matterScript)[0] ?? [])
  add(
    'matter experiment',
    name,
    (text) => text.includes(basename(matterScript)) && word(name).test(text),
  );
const sandboxScript = 'firmware/nano/experiments/sandbox/build-sandbox-exp.sh';
const [modes = [], chips = []] = usage(sandboxScript);
for (const mode of modes)
  for (const chip of chips)
    add(
      'sandbox experiment',
      `${mode}-${chip}`,
      (text) =>
        text.includes(basename(sandboxScript)) && word(mode).test(text) && word(chip).test(text),
    );

// 4. ESPHome device configs (tracked files only; secrets never are).
const tracked = execFileSync(
  'git',
  // CI containers check out as another user; trust only this checkout, on the command line.
  ['-c', `safe.directory=${root}`, 'ls-files', 'firmware'],
  { cwd: root, encoding: 'utf8' },
)
  .split('\n')
  .filter((path) => /\.ya?ml$/.test(path) && !/secrets/.test(basename(path)));
// A package pulled in with `!include` is covered by building the config that includes it.
const includedBy = new Map<string, string>();
for (const path of tracked)
  for (const [, file] of read(path).matchAll(/!include (\S+)/g))
    includedBy.set(resolve(root, path, '..', file!).slice(root.length + 1), path);
for (const path of tracked)
  add('esphome config', path, (text) => word(includedBy.get(path) ?? path).test(text));

// 5. Native host tests: listed in the runner (test.ts, cases.ts, migrated.ts), and the runner runs in CI.
// A directory of shared helpers or nested tests counts when a listed test uses or lives in it.
const runner = ['test', 'cases', 'migrated']
  .map((name) => read(`packages/native/tools/${name}.ts`))
  .join('\n');
const nativeTests = readdirSync(resolve(root, 'packages/native/tests'));
const listed = nativeTests.filter(
  (file) => /\.cpp?$/.test(file) && runner.includes(`tests/${file}`),
);
const helpers = (dir: string) =>
  runner.includes(`tests/${dir}/`) ||
  listed.some((file) => read(`packages/native/tests/${file}`).includes(`#include "${dir}/`));
for (const file of nativeTests)
  add(
    'native test',
    file,
    (text) =>
      (runner.includes(`tests/${file}`) || helpers(file)) &&
      text.includes('packages/native/tools/test.ts'),
  );

const missing = items.filter((item) => item.covered.length === 0);
const width = Math.max(...items.map((item) => item.kind.length + item.name.length + 3));
for (const item of items)
  console.log(
    `${`${item.kind} · ${item.name}`.padEnd(width)}  ${item.covered.join(', ') || 'NOT COVERED'}`,
  );
console.log(
  `${items.length - missing.length}/${items.length} firmware artifacts covered by CI (${Object.keys(boards).length} boards)`,
);
if (missing.length > 0) {
  console.error(`Uncovered: ${missing.map((item) => `${item.kind} ${item.name}`).join('; ')}`);
  process.exit(1);
}

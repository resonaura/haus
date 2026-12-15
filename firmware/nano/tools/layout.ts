/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Shared-layout check for built firmware images. Native core units and firmware sources pass the
 * same structs to each other, so every capacity macro must resolve to the same value in every
 * translation unit of the main component. ESP-IDF keeps the target in sdkconfig.h, not on the
 * command line, so a header that forgets to include it silently picks the host-sized tables in
 * the units that include it first. This reruns each compile command with -E -dM and compares
 * every HAUS_* macro across units.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { cache } from './sdk.ts';

interface Entry {
  readonly directory: string;
  readonly file: string;
  readonly command?: string;
  readonly arguments?: readonly string[];
}

/** Splits a compile_commands.json command the way a POSIX shell would (quotes, backslashes). */
function split(command: string): string[] {
  const out: string[] = [];
  let word = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command.charAt(i);
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (c === '\\' && i + 1 < command.length) {
      word += command.charAt(++i);
      started = true;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (c === ' ' || c === '\t' || c === '\n') {
      if (started || word !== '') out.push(word);
      word = '';
      started = false;
    } else {
      word += c;
      started = true;
    }
  }
  if (started || word !== '') out.push(word);
  return out;
}

/** The HAUS_* macros a unit ends up with. */
function macros(entry: Entry): Map<string, string> {
  const args = entry.arguments ? [...entry.arguments] : split(entry.command ?? '');
  const compiler = args.shift();
  if (compiler === undefined) throw new Error(`empty compile command for ${entry.file}`);
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '-o') i++;
    else if (arg !== '-c') kept.push(arg);
  }
  const run = spawnSync(compiler, [...kept, '-E', '-dM'], {
    cwd: entry.directory,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0)
    throw new Error(`preprocessing ${entry.file} failed: ${run.stderr.slice(0, 400)}`);
  const found = new Map<string, string>();
  for (const line of run.stdout.split('\n')) {
    const match = /^#define (HAUS_[A-Z0-9_]+) (.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) found.set(match[1], match[2].trim());
  }
  return found;
}

/** Mismatches in one image; units of the main component only (other components are SDK code). */
function check(build: string): string[] {
  const entries = JSON.parse(readFileSync(join(build, 'compile_commands.json'), 'utf8')) as Entry[];
  const units = entries.filter(
    (e) => /[\\/]main[\\/]/.test(e.file) && !/[\\/]build[\\/]/.test(e.file),
  );
  const values = new Map<string, Map<string, string>>(); // macro -> unit -> value
  for (const unit of units) {
    const name = unit.file.slice(unit.file.search(/[\\/]main[\\/]/) + 6);
    for (const [macro, value] of macros(unit)) {
      const byUnit = values.get(macro) ?? new Map<string, string>();
      byUnit.set(name, value);
      values.set(macro, byUnit);
    }
  }
  const problems: string[] = [];
  for (const [macro, byUnit] of values) {
    if (new Set(byUnit.values()).size <= 1) continue;
    const seen = [...byUnit].map(([unit, value]) => `${unit}=${value}`).join(', ');
    problems.push(`${macro} differs between units: ${seen}`);
  }
  if (units.length === 0) problems.push('no units of the main component in compile_commands.json');
  return problems;
}

function main(names: readonly string[]) {
  const images =
    names.length > 0 ? names : readdirSync(cache).filter((d) => d.startsWith('nano-main'));
  let checked = 0;
  const failures: string[] = [];
  for (const image of images) {
    const dir = image.startsWith('nano-') ? image : `nano-${image}`;
    const build = join(cache, dir, 'build');
    if (!existsSync(join(build, 'compile_commands.json'))) {
      if (names.length > 0) failures.push(`${image}: not built`);
      continue;
    }
    const problems = check(build);
    for (const p of problems) failures.push(`${dir}: ${p}`);
    console.log(`${problems.length === 0 ? 'PASS' : 'FAIL'} ${dir}`);
    checked++;
  }
  if (checked === 0) failures.push('no built main images under .cache/nano');
  if (failures.length > 0) {
    for (const f of failures) console.error('LAYOUT MISMATCH:', f);
    process.exit(1);
  }
  console.log(`Shared layouts agree in ${checked} image(s).`);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2));

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import lock from '../sdk-lock.json' with { type: 'json' };
import { bootstrapPython, idfPython } from './host.ts';

export const root = resolve(import.meta.dirname, '../../..');
export const cache = resolve(root, '.cache/nano');
export const python = idfPython(resolve(cache, 'tools/python_env/idf5.5_py3.12_env'));
export const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

export function sdk(bootstrap = false) {
  mkdirSync(cache, { recursive: true });
  for (const [dir, repo, tag] of [
    ['idf', 'esp-idf', lock.idf],
    ['espressif__esp_hosted', 'esp-hosted-mcu', lock.hosted],
  ] as const) {
    const cwd = resolve(cache, dir);
    if (bootstrap && !existsSync(cwd))
      git(
        'clone',
        '--branch',
        tag.tag,
        '--depth',
        '1',
        'https://github.com/espressif/' + repo + '.git',
        cwd,
      );
    if (git('-C', cwd, 'rev-parse', 'HEAD') !== tag.commit) throw new Error('SDK commit mismatch');
    if (bootstrap)
      execFileSync('git', ['submodule', 'update', '--init', '--depth', '1', '--jobs', '2'], {
        cwd,
        stdio: 'inherit',
      });
    if (
      git('-C', cwd, 'status', '--porcelain', '--untracked-files=no') ||
      /^[+U-]/m.test(git('-C', cwd, 'submodule', 'status'))
    )
      throw new Error('SDK modified or submodule missing');
  }
  const cwd = resolve(cache, 'idf');
  if (sha(readFileSync(resolve(cwd, 'tools/tools.json'))) !== lock.idf.toolsSha256)
    throw new Error('Unexpected toolchain manifest');
  for (const [chip, width] of Object.entries(lock.secureVersionBits)) {
    const table = readFileSync(
      resolve(cwd, 'components/efuse', chip, 'esp_efuse_table.csv'),
      'utf8',
    );
    if (Number(/^SECURE_VERSION,\s+EFUSE_BLK[03],\s*\d+,\s*(\d+),/m.exec(table)?.[1]) !== width)
      throw new Error('Unexpected SECURE_VERSION width for ' + chip);
  }
  if (bootstrap) {
    const env = { ...process.env, IDF_PATH: cwd, IDF_TOOLS_PATH: resolve(cache, 'tools') };
    for (const args of [
      ['install', 'xtensa-esp-elf', 'riscv32-esp-elf', 'esp32ulp-elf', 'esp-rom-elfs'],
      ['install-python-env'],
    ]) {
      const [launcher, ...prefix] = bootstrapPython();
      execFileSync(launcher, [...prefix, 'tools/idf_tools.py', ...args], {
        env,
        cwd,
        stdio: 'inherit',
      });
    }
  }
  return lock;
}

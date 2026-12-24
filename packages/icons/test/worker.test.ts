/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { findIconWorkerBinary } from '../src/node/index.js';

const run = promisify(execFile);
const here = fileURLToPath(new URL('.', import.meta.url));

describe('the icon worker', () => {
  it.each([
    ['Node', process.execPath, []],
    ['Bun', 'bun', ['--conditions=development']],
  ])('lets a program of %s end that has drawn icons', async (_name, command, args) => {
    const binary = findIconWorkerBinary();
    expect(binary, 'pnpm --filter @haus/icons build makes the worker').not.toBeNull();
    const { stdout } = await run(
      command,
      [...args, resolve(here, 'fixtures/draw.ts'), String(binary)],
      { cwd: here, timeout: 10_000 },
    );
    expect(stdout.trim()).toBe('cpp 12');
  });
});

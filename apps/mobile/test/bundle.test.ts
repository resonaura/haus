/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');
const sources = (directory: string): string[] =>
  readdirSync(join(root, directory), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => join(directory, name));

/**
 * The index of the core exports a class `Commands`. React Native keeps that name for itself, and
 * its Babel plugin stops the whole bundle. Types leave no import behind, so they may come from there.
 */
it('takes values of the core from its parts and not from its index', () => {
  const values = ['apps/mobile/src', 'packages/client/src', 'packages/ui/src']
    .flatMap(sources)
    .filter((file) =>
      [
        ...readFileSync(join(root, file), 'utf8').matchAll(
          /^import ([^;]*?) from '@haus\/core';/gms,
        ),
      ]
        .map(([, names = '']) => names)
        .some((names) => !names.startsWith('type ') && /[{,]\s*(?!type\b)\w/.test(names)),
    );
  expect(values).toEqual([]);
});

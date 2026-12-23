/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { wristVectors } from './scenarios.js';

const file = new URL('../../../../apps/watch/vectors/wrist.json', import.meta.url);

/** One scenario to a line, so that a change shows which one it is about. */
const lines = (vectors: object): string =>
  `{\n${Object.entries(vectors)
    .map(([key, value]) => {
      const items = Array.isArray(value)
        ? `[\n${value.map((item) => JSON.stringify(item)).join(',\n')}\n]`
        : JSON.stringify(value);
      return `${JSON.stringify(key)}: ${items}`;
    })
    .join(',\n')}\n}`;

it('gives the apps for the wrist the behaviour that is here', () => {
  const vectors = JSON.parse(JSON.stringify(wristVectors()));
  if (process.env.WRITE_VECTORS) writeFileSync(file, `${lines(vectors)}\n`);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(vectors);
});

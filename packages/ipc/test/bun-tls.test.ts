/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('constrains the actual Bun TLS provider to the hybrid-only listener group', () => {
  const script = fileURLToPath(new URL('./bunprobe.mjs', import.meta.url));
  const output = execFileSync('bun', [script], { encoding: 'utf8', timeout: 15_000 });
  const result: unknown = JSON.parse(output);
  expect(result).toMatchObject({
    runtime: 'bun',
    security: {
      protocol: 'TLSv1.3',
      negotiatedGroup: 'X25519MLKEM768',
      negotiatedGroupEvidence: 'constrained',
      keyEstablishment: 'hybrid',
      certificateAuthenticated: true,
      resumed: false,
    },
  });
});

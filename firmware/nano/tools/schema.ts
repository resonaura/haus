/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import schema from '../schemas/health.json' with { type: 'json' };

const file = resolve(import.meta.dirname, '../generated/health.h');
if (
  schema.encoding !== 'little-endian' ||
  schema.version !== 1 ||
  schema.requestBytes !== 5 ||
  schema.responseBytes !== 10 ||
  schema.requestId !== 0x484e01 ||
  schema.responseId !== 0x484e02
)
  throw new Error('Unreviewed health ABI change');
const output = [
  '/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */',
  '#pragma once',
  '#define HAUS_HEALTH_REQUEST ' + schema.requestId,
  '#define HAUS_HEALTH_RESPONSE ' + schema.responseId,
  '#define HAUS_HEALTH_VERSION ' + schema.version,
  '#define HAUS_REQUEST_BYTES ' + schema.requestBytes,
  '#define HAUS_HEALTH_BYTES ' + schema.responseBytes,
  '',
].join('\n');
if (process.argv[2] === '--write') writeFileSync(file, output);
else if (readFileSync(file, 'utf8') !== output) throw new Error('Stale generated health header');

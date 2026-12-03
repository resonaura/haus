/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { stageAudioOutput } from '@haus/media/build';

await stageAudioOutput(resolve('out/media'));
if (existsSync(resolve('out/gpui'))) {
  await stageAudioOutput(resolve('out/gpui'));
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ChildProcess } from 'node:child_process';
import type { MediaRuntime } from '@haus/media/pipeline';
import { spawnHomeKitSnapshot } from '@haus/media/stream';
import type { MediaContext } from '../contracts.js';

export interface SnapshotHost {
  runtime: MediaRuntime;
  context(value: MediaContext): Promise<string>;
  child(create: () => ChildProcess, admitted?: boolean): ChildProcess;
  kill(child: ChildProcess | undefined): void;
}

export async function snapshotHomeKitStream(host: SnapshotHost, value: MediaContext) {
  const input = await host.context(value);
  const child = host.child(() => spawnHomeKitSnapshot(host.runtime, input), false);
  const chunks: Buffer[] = [];
  let bytes = 0;
  const timer = setTimeout(() => host.kill(child), 8000);
  try {
    for await (const data of child.stdout!) {
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
      bytes += chunk.length;
      if (bytes > 2 * 1024 ** 2) throw Error('homekit_snapshot_too_large');
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    if (!data.length || data[0] !== 255 || data[1] !== 216)
      throw Error('homekit_snapshot_unavailable');
    return { buffer: data, mime: 'image/jpeg' };
  } finally {
    clearTimeout(timer);
    host.kill(child);
  }
}

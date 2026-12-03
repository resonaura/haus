/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { defaultMediaRuntime, type MediaRuntime } from '@haus/media/pipeline';

export interface PhysicalAudioDeviceDescriptor {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly kind: 'playback' | 'capture';
}

/**
 * Safely enumerates OS audio hardware via the bundled `haus-media-output --list-devices` probe.
 * Never opens playback speakers or transmits any sound during enumeration.
 */
export async function probePhysicalAudioDevices(
  runtime: MediaRuntime = defaultMediaRuntime,
): Promise<readonly PhysicalAudioDeviceDescriptor[]> {
  return new Promise((resolve) => {
    let child;
    try {
      child = runtime.spawn('audio', ['--list-devices'], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      resolve([]);
      return;
    }

    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve([]);
    }, 2500);
    timer.unref();

    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.once('error', () => {
      clearTimeout(timer);
      resolve([]);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        resolve([]);
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) {
          resolve([]);
          return;
        }
        const results: PhysicalAudioDeviceDescriptor[] = [];
        for (const item of parsed) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as { id?: unknown }).id === 'string' &&
            typeof (item as { name?: unknown }).name === 'string'
          ) {
            const entry = item as {
              id: string;
              name: string;
              isDefault?: unknown;
              kind?: unknown;
            };
            results.push({
              id: entry.id,
              name: entry.name,
              isDefault: Boolean(entry.isDefault),
              kind: entry.kind === 'capture' ? 'capture' : 'playback',
            });
          }
        }
        resolve(results);
      } catch {
        resolve([]);
      }
    });
  });
}

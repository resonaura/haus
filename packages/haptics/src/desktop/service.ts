/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { HapticController } from '../controller.js';
import * as koffi from 'koffi';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DEFAULT_HAPTICS, parseHapticPreferences, type HapticPreferences } from '../contracts.js';
import { macPerformer, NativeHaptics } from './standard.js';
import { linuxActuator } from './linux.js';
import { macActuator } from './macos.js';
import { unavailable, type HapticBackend } from '../backend.js';

function loadBackend(preferences: HapticPreferences): HapticBackend {
  if (!['darwin', 'linux'].includes(process.platform))
    return unavailable('Programmable trackpad feedback is unavailable on this platform.');
  return process.platform === 'darwin'
    ? macActuator(koffi, preferences.activation)
    : linuxActuator(koffi, undefined, undefined, preferences.activation);
}

export class DesktopHaptics extends HapticController {
  constructor(
    preferences: HapticPreferences,
    save: (next: HapticPreferences) => Promise<void>,
    active: () => boolean,
    load = loadBackend,
    standard = new NativeHaptics(process.platform, () => macPerformer(koffi)),
    now = () => performance.now(),
  ) {
    super(preferences, save, active, load, standard, now);
  }
}

export async function openDesktopHaptics(
  directory: string,
  active: () => boolean,
): Promise<DesktopHaptics> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'haptics');
  let preferences = DEFAULT_HAPTICS;
  let setupIssue = false;
  try {
    const source = await readFile(path, 'utf8');
    if (source.length > 4096) throw new Error('Haptic settings are too large.');
    preferences = parseHapticPreferences(JSON.parse(source));
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
      preferences = { ...DEFAULT_HAPTICS, enabled: false };
      setupIssue = true;
    }
  }
  const service = new DesktopHaptics(
    preferences,
    async (next) => {
      const temporary = path + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, JSON.stringify(next) + '\n', { mode: 0o600 });
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    },
    active,
  );
  if (setupIssue) service.reportSetupFailure();
  else if (preferences.enabled && preferences.activation && active()) service.probe();
  return service;
}

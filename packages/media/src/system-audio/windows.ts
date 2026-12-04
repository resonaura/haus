/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type WindowsCommandRunner = (
  cmd: string,
  args: readonly string[],
) => Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }>;

const defaultWindowsRunner: WindowsCommandRunner = async (cmd, args) => {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, [...args], { timeout: 20_000 });
    return { stdout, stderr, exitCode: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? (err instanceof Error ? err.message : String(err)),
      exitCode: typeof e.code === 'number' ? e.code : 1,
    };
  }
};

export interface WindowsDriverLifecycleStatus {
  readonly driverInstalled: boolean;
  readonly serviceState: 'running' | 'stopped' | 'missing';
  readonly publishedInfName?: string;
  readonly hardwareId: 'ROOT\\HausAudioWaveRT' | 'ROOT\\HausAudioWaveCyclic';
  readonly secureBootPreserved: true;
  readonly detail: string;
}

export async function inspectWindowsVirtualAudioDriver(options?: {
  readonly legacyXp?: boolean;
  readonly runner?: WindowsCommandRunner;
}): Promise<WindowsDriverLifecycleStatus> {
  const runner = options?.runner ?? defaultWindowsRunner;
  const serviceName = options?.legacyXp ? 'HausAudioWaveCyclic' : 'HausAudioWaveRT';
  const infBase = options?.legacyXp ? 'hausaudiowavecyclic.inf' : 'hausaudiowavert.inf';
  const hardwareId = options?.legacyXp ? 'ROOT\\HausAudioWaveCyclic' : 'ROOT\\HausAudioWaveRT';

  const [enumRes, scRes] = await Promise.all([
    runner('pnputil', ['/enum-drivers']),
    runner('sc', ['query', serviceName]),
  ]);

  let publishedInfName: string | undefined;
  const blocks = enumRes.stdout.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (block.toLowerCase().includes(infBase)) {
      const m = /Published Name\s*:\s*(\S+)/i.exec(block);
      publishedInfName = m?.[1];
      break;
    }
  }

  let serviceState: 'running' | 'stopped' | 'missing' = 'missing';
  if (scRes.exitCode === 0) {
    serviceState = /RUNNING/i.test(scRes.stdout) ? 'running' : 'stopped';
  }

  const driverInstalled = Boolean(publishedInfName) || serviceState !== 'missing';
  return {
    driverInstalled,
    serviceState,
    ...(publishedInfName ? { publishedInfName } : {}),
    hardwareId,
    secureBootPreserved: true,
    detail: driverInstalled
      ? `${serviceName} registered (${publishedInfName ?? 'service present'}, state=${serviceState})`
      : `${serviceName} not installed in Windows driver store`,
  };
}

export async function installWindowsVirtualAudioDriver(options: {
  readonly driverDirectory: string;
  readonly legacyXp?: boolean;
  readonly runner?: WindowsCommandRunner;
}): Promise<{
  readonly ok: boolean;
  readonly status: WindowsDriverLifecycleStatus;
  readonly error?: string;
}> {
  const runner = options.runner ?? defaultWindowsRunner;
  const infFile = join(
    options.driverDirectory,
    options.legacyXp ? 'HausAudioWaveCyclic.inf' : 'HausAudioWaveRT.inf',
  );
  const sysFile = join(
    options.driverDirectory,
    options.legacyXp ? 'HausAudioWaveCyclic.sys' : 'HausAudioWaveRT.sys',
  );
  const catFile = join(
    options.driverDirectory,
    options.legacyXp ? 'HausAudioWaveCyclic.cat' : 'HausAudioWaveRT.cat',
  );

  if (!existsSync(infFile) || !existsSync(sysFile) || !existsSync(catFile)) {
    const status = await inspectWindowsVirtualAudioDriver({
      ...(options.legacyXp !== undefined ? { legacyXp: options.legacyXp } : {}),
      runner,
    });
    return {
      ok: false,
      status,
      error:
        'Signed Windows driver artifacts (.inf, .sys, .cat) are missing; Secure Boot and Driver Signature Enforcement will not be disabled.',
    };
  }

  const addRes = await runner('pnputil', ['/add-driver', infFile, '/install']);
  if (addRes.exitCode !== 0) {
    const status = await inspectWindowsVirtualAudioDriver({
      ...(options.legacyXp !== undefined ? { legacyXp: options.legacyXp } : {}),
      runner,
    });
    return { ok: false, status, error: addRes.stderr || `pnputil exited ${addRes.exitCode}` };
  }

  const hwId = options.legacyXp ? 'ROOT\\HausAudioWaveCyclic' : 'ROOT\\HausAudioWaveRT';
  await runner('devcon', ['install', infFile, hwId]);
  const status = await inspectWindowsVirtualAudioDriver({
    ...(options.legacyXp !== undefined ? { legacyXp: options.legacyXp } : {}),
    runner,
  });
  return {
    ok: status.driverInstalled,
    status,
    ...(status.driverInstalled
      ? {}
      : { error: 'Driver installed in store but device registration not observed.' }),
  };
}

export async function uninstallWindowsVirtualAudioDriver(options?: {
  readonly legacyXp?: boolean;
  readonly runner?: WindowsCommandRunner;
}): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const runner = options?.runner ?? defaultWindowsRunner;
  const current = await inspectWindowsVirtualAudioDriver(options);
  const hwId = current.hardwareId;
  await runner('devcon', ['remove', hwId]);
  if (current.publishedInfName) {
    const del = await runner('pnputil', ['/delete-driver', current.publishedInfName, '/uninstall']);
    if (del.exitCode !== 0) {
      return { ok: false, error: del.stderr || `pnputil delete exited ${del.exitCode}` };
    }
  }
  return { ok: true };
}

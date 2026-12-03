/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HausLogger } from '@haus/core';

export const DESKTOP_LINKED_PACKAGES_TURBO_ARGS = [
  'run',
  'build',
  '--filter=@haus/desktop^...',
  '--filter=!@gpuix/native',
] as const;

export interface DesktopDevLaunchContext {
  readonly desktopRoot: string;
  readonly workspaceRoot: string;
  readonly env: NodeJS.ProcessEnv;
  readonly log: HausLogger;
}

export interface DesktopDevProcessSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
}

export interface RunDesktopDevOptions {
  readonly label: string;
  readonly prepare: (context: DesktopDevLaunchContext) => Promise<DesktopDevProcessSpec>;
}

/**
 * Builds every linked workspace package consumed by `@haus/desktop` via Turborepo so both
 * Electron dev and GPUIX dev share one identical pre-launch package pipeline.
 */
export function buildLinkedDesktopPackages(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env.HAUS_DEV_DEPS_BUILT === '1') return;
  const turboBin = join(
    workspaceRoot,
    'node_modules/.bin',
    process.platform === 'win32' ? 'turbo.cmd' : 'turbo',
  );
  const result = spawnSync(turboBin, [...DESKTOP_LINKED_PACKAGES_TURBO_ARGS], {
    cwd: workspaceRoot,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Linked workspace package build failed with exit code ${result.status ?? 1}.`);
  }
}

export async function runDesktopDev(options: RunDesktopDevOptions): Promise<void> {
  const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const workspaceRoot = resolve(desktopRoot, '../..');

  buildLinkedDesktopPackages(workspaceRoot, process.env);

  const { createHausLogger } = await import('@haus/core');
  const log = createHausLogger('Desktop');
  const launchEnv: NodeJS.ProcessEnv = { ...process.env, HAUS_DEV_DEPS_BUILT: '1' };
  const localHubCa = join(homedir(), '.config/haus/pki/hub-root-ca.crt.pem');
  if (process.platform === 'darwin' && existsSync(localHubCa)) {
    // Node/Electron opt into macOS Keychain trust; add the Haus LAN CA when this dev machine has one.
    launchEnv.NODE_USE_SYSTEM_CA = '1';
    launchEnv.NODE_EXTRA_CA_CERTS ??= localHubCa;
  }

  let spec: DesktopDevProcessSpec;
  try {
    spec = await options.prepare({
      desktopRoot,
      workspaceRoot,
      env: launchEnv,
      log,
    });
  } catch (error) {
    log.error(`Could not prepare Haus development app (${options.label})`, error);
    process.exitCode = 1;
    return;
  }

  log.info(`Starting Haus development session (${options.label})`);
  const child = spawn(spec.command, [...spec.args], {
    cwd: spec.cwd ?? desktopRoot,
    env: spec.env,
    stdio: 'inherit',
  });

  const forwardSignals: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
  for (const signal of forwardSignals) {
    process.on(signal, () => {
      child.kill(signal);
    });
  }

  await new Promise<void>((resolveDone) => {
    child.on('error', (error) => {
      log.error(`Could not start Haus development session (${options.label})`, error);
      process.exitCode = 1;
      resolveDone();
    });
    child.on('close', (code, signal) => {
      process.exitCode = code ?? (signal ? 1 : 0);
      resolveDone();
    });
  });
}

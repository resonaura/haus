/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Build-host adapters for the Nano tools (Phase 78 §55.2): host detection, the Python layout the
 * ESP-IDF installer creates, and the pinned esp-emu download. Hosts without an upstream build get
 * an explicit route instead of a path that only exists on one developer machine.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import lock from '../sdk-lock.json' with { type: 'json' };

export type HostKey = `${NodeJS.Platform}-${string}`;

export const hostKey = (platform = process.platform, arch = process.arch): HostKey =>
  `${platform}-${arch}`;

/** The interpreter inside an ESP-IDF Python environment (`Scripts` on Windows). */
export function idfPython(envDir: string, platform = process.platform): string {
  return platform === 'win32'
    ? join(envDir, 'Scripts', 'python.exe')
    : join(envDir, 'bin', 'python');
}

/** Python 3.12 launcher for `idf_tools.py`; `HAUS_PYTHON` overrides it. */
export function bootstrapPython(platform = process.platform): readonly [string, ...string[]] {
  const override = process.env.HAUS_PYTHON;
  if (override) return [override];
  return platform === 'win32' ? ['py', '-3.12'] : ['python3.12'];
}

const emuAssets: Readonly<Record<string, { readonly name: string; readonly sha256: string }>> =
  lock.espEmu.assets;

const emuAsset = (key: HostKey) => (Object.hasOwn(emuAssets, key) ? emuAssets[key] : undefined);

export class EspEmuUnavailable extends Error {
  constructor(key: HostKey) {
    super(
      `esp-emu ${lock.espEmu.version} has no ${key} build (upstream ships ` +
        `${Object.keys(lock.espEmu.assets).join(', ')}). Run the emulator smoke tests in a Linux ` +
        `container or WSL2 instead.`,
    );
    this.name = 'EspEmuUnavailable';
  }
}

/** Path of the pinned esp-emu binary for this host; throws when upstream has no build for it. */
export function espEmuBinary(cache: string, key = hostKey()): string {
  const asset = emuAsset(key);
  if (!asset) throw new EspEmuUnavailable(key);
  return join(cache, 'tools', 'esp-emu', asset.name, 'esp-emu');
}

/** Downloads, verifies and unpacks the pinned esp-emu release for this host. */
export async function installEspEmu(cache: string, key = hostKey()): Promise<string> {
  const asset = emuAsset(key);
  if (!asset) throw new EspEmuUnavailable(key);
  const binary = espEmuBinary(cache, key);
  if (existsSync(binary)) return binary;
  const dir = join(cache, 'tools', 'esp-emu');
  mkdirSync(dir, { recursive: true });
  const archive = join(dir, `${asset.name}.tar.gz`);
  const response = await fetch(`${lock.espEmu.url}${asset.name}.tar.gz`);
  if (!response.ok) throw new Error(`esp-emu download failed (${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== asset.sha256) throw new Error(`esp-emu SHA-256 mismatch: ${digest}`);
  writeFileSync(archive, bytes);
  try {
    execFileSync('tar', ['-xzf', archive, '-C', dir], { stdio: 'inherit' });
  } catch (error) {
    rmSync(join(dir, asset.name), { recursive: true, force: true });
    throw error;
  }
  if (!existsSync(binary)) throw new Error(`esp-emu archive did not contain ${asset.name}/esp-emu`);
  return binary;
}

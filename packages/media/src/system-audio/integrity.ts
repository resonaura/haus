/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecRunner } from './lifecycle.js';

export type DriverSigningStatus =
  'signed-valid' | 'ad-hoc-dev' | 'unsigned' | 'invalid' | 'unknown';

export interface TrustedDriverManifest {
  readonly schemaVersion: 1;
  readonly driverBinarySha256: string;
  readonly driverPlistSha256: string;
  readonly signingMode?: 'ad-hoc-dev' | 'developer-id';
}

export interface DriverBundleIntegrityReport {
  readonly validStructure: boolean;
  readonly sha256?: string;
  readonly plistSha256?: string;
  readonly manifestVerified?: boolean;
  readonly signingStatus: DriverSigningStatus;
  readonly reason?: string;
}

export async function verifyMacosDriverBundleIntegrity(
  bundlePath: string,
  runExec?: ExecRunner,
  trustedManifestPath?: string,
): Promise<DriverBundleIntegrityReport> {
  const plistPath = join(bundlePath, 'Contents', 'Info.plist');
  const binPath = join(bundlePath, 'Contents', 'MacOS', 'HausAudio');
  try {
    const [pStat, bStat] = await Promise.all([stat(plistPath), stat(binPath)]);
    if (!pStat.isFile() || !bStat.isFile() || bStat.size < 4096) {
      return {
        validStructure: false,
        signingStatus: 'unknown',
        reason: 'incomplete_driver_bundle',
      };
    }
    const [plistBytes, binBytes] = await Promise.all([readFile(plistPath), readFile(binPath)]);
    const sha256 = createHash('sha256').update(binBytes).digest('hex');
    const plistSha256 = createHash('sha256').update(plistBytes).digest('hex');

    let manifestVerified: boolean | undefined;
    if (trustedManifestPath) {
      try {
        const raw = JSON.parse(
          await readFile(trustedManifestPath, 'utf8'),
        ) as Partial<TrustedDriverManifest>;
        manifestVerified =
          raw.driverBinarySha256 === sha256 && raw.driverPlistSha256 === plistSha256;
        if (!manifestVerified) {
          return {
            validStructure: false,
            sha256,
            plistSha256,
            manifestVerified: false,
            signingStatus: 'invalid',
            reason: 'driver_manifest_digest_mismatch',
          };
        }
      } catch {
        return {
          validStructure: false,
          sha256,
          plistSha256,
          manifestVerified: false,
          signingStatus: 'unknown',
          reason: 'missing_trusted_driver_manifest',
        };
      }
    }

    let signingStatus: DriverSigningStatus = 'unknown';
    if (runExec && process.platform === 'darwin') {
      try {
        await runExec('codesign', ['--verify', '--deep', '--strict', bundlePath]);
        const details = await runExec('codesign', ['-dv', bundlePath]).catch(() => ({
          stdout: '',
          stderr: '',
        }));
        const combined = `${details.stdout}\n${details.stderr}`;
        signingStatus = combined.includes('Signature=adhoc') ? 'ad-hoc-dev' : 'signed-valid';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        signingStatus = msg.includes('not signed at all') ? 'unsigned' : 'invalid';
      }
    }
    return {
      validStructure: true,
      sha256,
      plistSha256,
      ...(manifestVerified !== undefined ? { manifestVerified } : {}),
      signingStatus,
    };
  } catch {
    return {
      validStructure: false,
      signingStatus: 'unknown',
      reason: 'missing_driver_bundle_files',
    };
  }
}

export interface PickerOwnerLease {
  readonly acquired: boolean;
  readonly ownerClient?: string;
  readonly ownerPid?: number;
  readonly release: () => Promise<void>;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return !(err instanceof Error && 'code' in err && err.code === 'ESRCH');
  }
}

/**
 * Coordinates single-authoritative-client ownership for OS system-audio default-output events
 * so running Electron and GPUIX simultaneously never opens competing destination pickers.
 */
export async function acquireSingleOwnerPickerLease(
  clientKind: 'electron' | 'gpuix',
  leasePath = join(homedir() || tmpdir(), '.haus', 'locks', 'system-audio-picker.owner.json'),
): Promise<PickerOwnerLease> {
  await mkdir(join(leasePath, '..'), { recursive: true });
  const payload = JSON.stringify({ clientKind, pid: process.pid, acquiredAtMs: Date.now() });

  const tryCreate = async (): Promise<boolean> => {
    try {
      const fh = await open(leasePath, 'wx', 0o600);
      try {
        await fh.writeFile(payload, 'utf8');
      } finally {
        await fh.close();
      }
      return true;
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === 'EEXIST') return false;
      throw err;
    }
  };

  if (!(await tryCreate())) {
    try {
      const existing = JSON.parse(await readFile(leasePath, 'utf8')) as {
        clientKind?: string;
        pid?: number;
      };
      if (existing.pid === process.pid && existing.clientKind === clientKind) {
        return {
          acquired: true,
          ownerClient: clientKind,
          ownerPid: process.pid,
          release: async () => {
            await rm(leasePath, { force: true }).catch(() => undefined);
          },
        };
      }
      if (existing.pid && !isPidAlive(existing.pid)) {
        await rm(leasePath, { force: true }).catch(() => undefined);
        if (await tryCreate()) {
          return {
            acquired: true,
            ownerClient: clientKind,
            ownerPid: process.pid,
            release: async () => {
              await rm(leasePath, { force: true }).catch(() => undefined);
            },
          };
        }
      }
      return {
        acquired: false,
        ownerClient: existing.clientKind,
        ownerPid: existing.pid,
        release: async () => undefined,
      };
    } catch {
      return { acquired: false, release: async () => undefined };
    }
  }

  return {
    acquired: true,
    ownerClient: clientKind,
    ownerPid: process.pid,
    release: async () => {
      try {
        const cur = JSON.parse(await readFile(leasePath, 'utf8')) as { pid?: number };
        if (cur.pid === process.pid) await rm(leasePath, { force: true });
      } catch {
        // Already removed
      }
    },
  };
}

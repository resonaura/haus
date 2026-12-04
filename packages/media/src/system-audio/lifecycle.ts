/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, mkdir, open, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { verifyMacosDriverBundleIntegrity, type DriverSigningStatus } from './integrity.js';
import {
  probeHostLinuxAudioCapabilities,
  startLinuxVirtualSinkSession,
  type LinuxVirtualSinkSession,
} from './linux-runtime.js';
import type { NativeDriverPcmDiagnostics } from '@haus/core/media';

const execFileAsync = promisify(execFile);

export const MACOS_HAL_BUNDLE_NAME = 'HausAudio.driver';
export const MACOS_HAL_SYSTEM_DIR = '/Library/Audio/Plug-Ins/HAL';
export const MACOS_HAL_INSTALL_PATH = `${MACOS_HAL_SYSTEM_DIR}/${MACOS_HAL_BUNDLE_NAME}`;
export const MACOS_HAL_DEFAULT_UID = 'com.haus.audio.device.default';
export const AUDIO_OUTPUT_BINARY_NAME =
  process.platform === 'win32' ? 'haus-media-output.exe' : 'haus-media-output';

export type SystemDriverState =
  | 'not-installed'
  | 'bundled-uninstalled'
  | 'installing'
  | 'installed-idle'
  | 'installed-active'
  | 'degraded'
  | 'platform-restricted';

export interface SystemDriverStatusSnapshot {
  readonly platform: NodeJS.Platform;
  readonly state: SystemDriverState;
  readonly bundledDriverPath?: string;
  readonly installedDriverPath?: string;
  readonly coreAudioPresent: boolean;
  readonly isDefaultOutput: boolean;
  readonly defaultOutputUid?: string;
  readonly sampleRate?: number;
  readonly signingStatus?: DriverSigningStatus;
  readonly artifactSha256?: string;
  readonly rolledBack?: boolean;
  readonly linuxBackend?: string;
  readonly lastError?: string;
  readonly checkedAtMs: number;
  readonly capture?: NativeDriverPcmDiagnostics;
}

export interface ExecRunnerResult {
  readonly stdout: string;
  readonly stderr: string;
}

export type ExecRunner = (file: string, args: readonly string[]) => Promise<ExecRunnerResult>;

export interface SystemDriverLifecycleOptions {
  readonly platform?: NodeJS.Platform;
  readonly nativeOutputBinary?: string;
  readonly bundledDriverPath?: string;
  readonly installedDriverPath?: string;
  readonly lockFilePath?: string;
  readonly verifyMaxAttempts?: number;
  readonly verifyIntervalMs?: number;
  readonly runExec?: ExecRunner;
  readonly fileExists?: (path: string) => Promise<boolean>;
}

interface MacProbePayload {
  readonly present?: boolean;
  readonly isDefaultOutput?: boolean;
  readonly defaultOutputUid?: string;
  readonly sampleRate?: number;
  readonly unsupported?: boolean;
  readonly error?: string;
}

function defaultExecRunner(file: string, args: readonly string[]): Promise<ExecRunnerResult> {
  return execFileAsync(file, [...args], { timeout: file === 'osascript' ? 120_000 : 25_000 });
}

async function defaultFileExists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.F_OK);
    const info = await stat(path);
    return info.isFile() || info.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Transactional privileged macOS HAL install command:
 * - Preserves any existing driver bundle in `<target>.backup` BEFORE swapping (enabling genuine rollback).
 * - Never silently strips `com.apple.quarantine` as a substitute for valid signing/distribution trust.
 * - Sets strict `root:wheel` `755` ownership & permissions atomically before swapping into place.
 */
export function resolveMacosPrivilegeInstallCommand(
  sourceBundlePath: string,
  targetBundlePath = MACOS_HAL_INSTALL_PATH,
  options?: { readonly restartCoreAudio?: boolean },
): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const src = quote(sourceBundlePath);
  const dst = quote(targetBundlePath);
  const partial = quote(`${targetBundlePath}.partial`);
  const backup = quote(`${targetBundlePath}.backup`);
  const steps = [
    `mkdir -p ${quote(MACOS_HAL_SYSTEM_DIR)}`,
    `rm -rf ${partial} ${backup}`,
    `ditto ${src} ${partial}`,
    `chown -R root:wheel ${partial}`,
    `chmod -R 755 ${partial}`,
    `if [ -d ${dst} ]; then mv ${dst} ${backup}; fi`,
    `mv ${partial} ${dst}`,
  ];
  if (options?.restartCoreAudio !== false) {
    steps.push(
      `launchctl kickstart -kp system/com.apple.audio.coreaudiod || killall coreaudiod || true`,
    );
  }
  return steps.join(' && ');
}

export function resolveMacosPrivilegeRollbackCommand(
  targetBundlePath = MACOS_HAL_INSTALL_PATH,
): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const dst = quote(targetBundlePath);
  const partial = quote(`${targetBundlePath}.partial`);
  const backup = quote(`${targetBundlePath}.backup`);
  return [
    `rm -rf ${partial} ${dst}`,
    `if [ -d ${backup} ]; then mv ${backup} ${dst} && chown -R root:wheel ${dst} && chmod -R 755 ${dst}; fi`,
    `launchctl kickstart -kp system/com.apple.audio.coreaudiod || killall coreaudiod || true`,
  ].join(' && ');
}

export function resolveMacosPrivilegeUninstallCommand(
  targetBundlePath = MACOS_HAL_INSTALL_PATH,
): string {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const dst = quote(targetBundlePath);
  const backup = quote(`${targetBundlePath}.backup`);
  return [
    `rm -rf ${dst} ${backup}`,
    `launchctl kickstart -kp system/com.apple.audio.coreaudiod || killall coreaudiod || true`,
  ].join(' && ');
}

/**
 * Manages installation, non-destructive verification, locking, rollback, and default-device
 * switching for the OS system audio virtual driver without touching unrelated devices.
 */
export class SystemAudioDriverLifecycle {
  private readonly platform: NodeJS.Platform;
  private readonly runExec: ExecRunner;
  private readonly fileExists: (path: string) => Promise<boolean>;
  private readonly installedDriverPath: string;
  private readonly lockFilePath: string;
  private activeOperation: Promise<unknown> | null = null;
  private previousDefaultUid?: string;
  private linuxSession?: LinuxVirtualSinkSession;

  constructor(private readonly options: SystemDriverLifecycleOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.runExec = options.runExec ?? defaultExecRunner;
    this.fileExists = options.fileExists ?? defaultFileExists;
    this.installedDriverPath = options.installedDriverPath ?? MACOS_HAL_INSTALL_PATH;
    this.lockFilePath =
      options.lockFilePath ??
      join(homedir() || tmpdir(), '.haus', 'locks', 'system-audio-driver.lock');
  }

  private async withInstallLock<T>(work: () => Promise<T>): Promise<T> {
    if (this.activeOperation) {
      throw new Error('driver_lifecycle_operation_in_progress');
    }
    const run = async () => {
      await mkdir(join(this.lockFilePath, '..'), { recursive: true });
      const handle = await open(this.lockFilePath, 'wx').catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
          throw new Error('driver_lifecycle_lockfile_busy');
        }
        throw error;
      });
      try {
        await handle.writeFile(String(process.pid), 'utf8');
        return await work();
      } finally {
        await handle.close().catch(() => undefined);
        await rm(this.lockFilePath, { force: true }).catch(() => undefined);
      }
    };
    this.activeOperation = run();
    try {
      return await (this.activeOperation as Promise<T>);
    } finally {
      this.activeOperation = null;
    }
  }

  /**
   * Read-only non-destructive probe. Safe to run anytime without waking speakers or restarting audio daemons.
   */
  async probeStatus(isRoutingActive = false): Promise<SystemDriverStatusSnapshot> {
    const checkedAtMs = Date.now();
    const bundled =
      this.options.bundledDriverPath && (await this.fileExists(this.options.bundledDriverPath))
        ? this.options.bundledDriverPath
        : undefined;

    if (this.platform === 'darwin') {
      const installed = await this.fileExists(this.installedDriverPath);
      let probe: MacProbePayload = {};
      let lastError: string | undefined;
      if (this.options.nativeOutputBinary) {
        try {
          const { stdout } = await this.runExec(this.options.nativeOutputBinary, [
            '--probe-macos-hal',
            MACOS_HAL_DEFAULT_UID,
          ]);
          probe = JSON.parse(stdout.trim() || '{}') as MacProbePayload;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }

      const present = Boolean(probe.present);
      let state: SystemDriverState;
      if (installed && present) {
        state = isRoutingActive ? 'installed-active' : 'installed-idle';
      } else if (installed && !present) {
        state = 'degraded';
      } else if (bundled) {
        state = 'bundled-uninstalled';
      } else {
        state = 'not-installed';
      }

      return {
        platform: this.platform,
        state,
        bundledDriverPath: bundled,
        installedDriverPath: installed ? this.installedDriverPath : undefined,
        coreAudioPresent: present,
        isDefaultOutput: Boolean(probe.isDefaultOutput),
        defaultOutputUid: probe.defaultOutputUid,
        sampleRate: probe.sampleRate,
        lastError: lastError ?? probe.error,
        checkedAtMs,
      };
    }

    if (this.platform === 'linux') {
      const active = Boolean(this.linuxSession);
      return {
        platform: this.platform,
        state: active
          ? isRoutingActive
            ? 'installed-active'
            : 'installed-idle'
          : 'bundled-uninstalled',
        coreAudioPresent: active,
        isDefaultOutput: active,
        linuxBackend: this.linuxSession?.backend,
        checkedAtMs,
      };
    }

    if (this.platform === 'win32') {
      const installed = bundled ? await this.fileExists(this.installedDriverPath) : false;
      return {
        platform: this.platform,
        state: installed
          ? isRoutingActive
            ? 'installed-active'
            : 'installed-idle'
          : bundled
            ? 'bundled-uninstalled'
            : 'not-installed',
        bundledDriverPath: bundled,
        installedDriverPath: installed ? this.installedDriverPath : undefined,
        coreAudioPresent: installed,
        isDefaultOutput: false,
        checkedAtMs,
      };
    }

    return {
      platform: this.platform,
      state: 'platform-restricted',
      coreAudioPresent: false,
      isDefaultOutput: false,
      lastError: `unsupported_platform:${this.platform}`,
      checkedAtMs,
    };
  }

  /**
   * Starts the deduplicated Linux virtual sink runtime (PipeWire / PulseAudio / JACK / ALSA)
   * when running on Linux; safe no-op on other platforms.
   */
  async ensureLinuxRuntimeReady(): Promise<SystemDriverStatusSnapshot> {
    if (this.platform !== 'linux') return this.probeStatus(false);
    if (this.linuxSession) return this.probeStatus(false);
    const capabilities = await probeHostLinuxAudioCapabilities(this.runExec);
    this.linuxSession = await startLinuxVirtualSinkSession(
      {
        sinkId: 'haus_audio',
        displayName: 'Haus Audio',
        channels: 2,
        sampleRate: 48000,
      },
      {
        capabilities,
        runExec: this.runExec,
      },
    );
    return this.probeStatus(false);
  }

  async stopLinuxRuntime(): Promise<void> {
    await this.linuxSession?.stop().catch(() => undefined);
    this.linuxSession = undefined;
  }

  /**
   * Installs the OS virtual audio driver using one single OS privilege prompt, preserving any
   * previous working bundle for genuine rollback if post-install verification fails.
   * Requires explicit user authorization (`userConfirmed === true`).
   */
  async installDriver(userConfirmed: boolean): Promise<SystemDriverStatusSnapshot> {
    if (!userConfirmed) {
      throw new Error('explicit_user_confirmation_required_for_driver_install');
    }
    if (this.platform === 'linux') {
      return this.ensureLinuxRuntimeReady();
    }
    if (this.platform !== 'darwin') {
      return this.probeStatus(false);
    }
    const sourceBundle = this.options.bundledDriverPath;
    if (!sourceBundle || !(await this.fileExists(sourceBundle))) {
      throw new Error('bundled_macos_hal_driver_missing');
    }

    return this.withInstallLock(async () => {
      // Enforce trusted app-bundle manifest integrity when driver-manifest.json is packaged alongside the bundle
      const manifestCandidate = join(dirname(sourceBundle), 'driver-manifest.json');
      const hasTrustedManifest = await defaultFileExists(manifestCandidate);
      const srcIntegrity = await verifyMacosDriverBundleIntegrity(
        sourceBundle,
        this.runExec,
        hasTrustedManifest ? manifestCandidate : undefined,
      );
      if (
        !srcIntegrity.validStructure ||
        srcIntegrity.signingStatus === 'invalid' ||
        srcIntegrity.signingStatus === 'unsigned'
      ) {
        throw new Error(srcIntegrity.reason ?? 'driver_bundle_integrity_check_failed');
      }
      // Idempotence: if driver is already healthy and SHA-256 identical, do NOT reinstall or restart coreaudiod
      if (srcIntegrity.validStructure) {
        const existingSnap = await this.probeStatus(false);
        if (existingSnap.installedDriverPath && existingSnap.coreAudioPresent) {
          const dstIntegrity = await verifyMacosDriverBundleIntegrity(
            this.installedDriverPath,
            this.runExec,
          );
          if (dstIntegrity.sha256 && srcIntegrity.sha256 === dstIntegrity.sha256) {
            return {
              ...existingSnap,
              signingStatus: dstIntegrity.signingStatus,
              artifactSha256: dstIntegrity.sha256,
            };
          }
        }
      }

      const shellCmd = resolveMacosPrivilegeInstallCommand(sourceBundle, this.installedDriverPath);
      const appleScript = `do shell script "${shellCmd.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" with administrator privileges`;
      await this.runExec('osascript', ['-e', appleScript]);

      // Verify CoreAudio picks up the HAL endpoint cleanly (hosts with multiple HAL drivers take 2-6s after kickstart)
      const maxAttempts = this.options.verifyMaxAttempts ?? 24;
      const baseIntervalMs = this.options.verifyIntervalMs ?? 350;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const snap = await this.probeStatus(false);
        if (snap.installedDriverPath && snap.coreAudioPresent) {
          return {
            ...snap,
            signingStatus: srcIntegrity.signingStatus,
            artifactSha256: srcIntegrity.sha256,
          };
        }
        await new Promise((r) => setTimeout(r, baseIntervalMs));
      }

      // Genuine transactional rollback: restore previous working driver bundle & OS default output!
      const rollbackCmd = resolveMacosPrivilegeRollbackCommand(this.installedDriverPath);
      const rollbackScript = `do shell script "${rollbackCmd.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" with administrator privileges`;
      await this.runExec('osascript', ['-e', rollbackScript]).catch(() => undefined);
      await this.restorePreviousDefaultOutput().catch(() => undefined);

      const degraded = await this.probeStatus(false);
      return {
        ...degraded,
        state: 'degraded',
        rolledBack: true,
        signingStatus: srcIntegrity.signingStatus,
        artifactSha256: srcIntegrity.sha256,
        lastError: degraded.lastError ?? 'coreaudio_did_not_enumerate_installed_hal_rolled_back',
      };
    });
  }

  async uninstallDriver(userConfirmed: boolean): Promise<SystemDriverStatusSnapshot> {
    if (!userConfirmed) {
      throw new Error('explicit_user_confirmation_required_for_driver_uninstall');
    }
    if (this.platform !== 'darwin') {
      return this.probeStatus(false);
    }
    return this.withInstallLock(async () => {
      await this.restorePreviousDefaultOutput().catch(() => undefined);
      const shellCmd = resolveMacosPrivilegeUninstallCommand(this.installedDriverPath);
      const appleScript = `do shell script "${shellCmd.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" with administrator privileges`;
      await this.runExec('osascript', ['-e', appleScript]);
      return this.probeStatus(false);
    });
  }

  async switchOsDefaultToHausAudio(): Promise<SystemDriverStatusSnapshot> {
    if (this.platform !== 'darwin' || !this.options.nativeOutputBinary) {
      throw new Error('default_output_switch_unsupported');
    }
    const current = await this.probeStatus(false);
    if (!current.coreAudioPresent) {
      throw new Error('haus_audio_driver_not_ready');
    }
    if (
      !current.isDefaultOutput &&
      current.defaultOutputUid &&
      current.defaultOutputUid !== MACOS_HAL_DEFAULT_UID
    ) {
      this.previousDefaultUid = current.defaultOutputUid;
    }
    await this.runExec(this.options.nativeOutputBinary, [
      '--set-default-output',
      MACOS_HAL_DEFAULT_UID,
    ]);
    return this.probeStatus(true);
  }

  async restorePreviousDefaultOutput(): Promise<boolean> {
    if (
      this.platform !== 'darwin' ||
      !this.options.nativeOutputBinary ||
      !this.previousDefaultUid ||
      this.previousDefaultUid === MACOS_HAL_DEFAULT_UID
    ) {
      return false;
    }
    await this.runExec(this.options.nativeOutputBinary, [
      '--set-default-output',
      this.previousDefaultUid,
    ]);
    return true;
  }

  getSavedPreviousDefaultUid(): string | undefined {
    return this.previousDefaultUid;
  }
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { NativeDriverPcmDiagnostics } from '@haus/core/media';
import { acquireSingleOwnerPickerLease, type PickerOwnerLease } from './integrity.js';
import {
  AUDIO_OUTPUT_BINARY_NAME,
  MACOS_HAL_BUNDLE_NAME,
  MACOS_HAL_DEFAULT_UID,
  SystemAudioDriverLifecycle,
  type SystemDriverStatusSnapshot,
} from './lifecycle.js';
import { startSystemAudioNativeUplink } from './native-uplink.js';

export function resolveDesktopMediaArtifactPaths(): {
  readonly nativeOutputBinary?: string;
  readonly bundledDriverPath?: string;
} {
  const execDir = dirname(process.execPath);
  const cacheSubdir = join('.cache', 'media-audio', `${process.platform}-${process.arch}`);
  const dirs = [
    join(process.cwd(), 'out', 'media'),
    join(process.cwd(), 'apps', 'desktop', 'out', 'media'),
    join(execDir, 'media'),
    execDir,
    join(process.cwd(), 'out', 'gpui'),
    join(process.cwd(), 'apps', 'desktop', 'out', 'gpui'),
    join(process.cwd(), cacheSubdir),
    join(process.cwd(), '..', '..', cacheSubdir),
  ];
  let nativeOutputBinary: string | undefined;
  let bundledDriverPath: string | undefined;
  for (const dir of dirs) {
    const bin = join(dir, AUDIO_OUTPUT_BINARY_NAME);
    if (!nativeOutputBinary && existsSync(bin)) nativeOutputBinary = bin;
    const drv = join(dir, MACOS_HAL_BUNDLE_NAME);
    if (!bundledDriverPath && existsSync(drv)) bundledDriverPath = drv;
  }
  return { nativeOutputBinary, bundledDriverPath };
}

export function createDesktopSystemAudioLifecycle(): SystemAudioDriverLifecycle {
  const { nativeOutputBinary, bundledDriverPath } = resolveDesktopMediaArtifactPaths();
  return new SystemAudioDriverLifecycle({
    nativeOutputBinary,
    bundledDriverPath,
  });
}

export async function startDesktopSystemAudioCoordinator(
  lifecycle: SystemAudioDriverLifecycle,
  onStatusChange?: (status: SystemDriverStatusSnapshot) => void,
  clientKind: 'electron' | 'gpuix' = 'gpuix',
): Promise<{
  readonly ownsPicker: boolean;
  readonly initialStatus: SystemDriverStatusSnapshot;
  readonly dispose: () => Promise<void>;
}> {
  const lease: PickerOwnerLease = await acquireSingleOwnerPickerLease(clientKind).catch(() => ({
    acquired: false,
    release: async () => undefined,
  }));

  const initialStatus =
    process.platform === 'linux'
      ? await lifecycle.ensureLinuxRuntimeReady().catch(() => lifecycle.probeStatus(false))
      : await lifecycle.probeStatus(false);

  if (lease.acquired && initialStatus.isDefaultOutput) {
    onStatusChange?.(initialStatus);
  }

  let disposed = false;
  let watcher: ChildProcess | undefined;
  let respawnTimer: ReturnType<typeof setTimeout> | undefined;
  const { nativeOutputBinary, bundledDriverPath } = resolveDesktopMediaArtifactPaths();

  const startDarwinWatcher = () => {
    if (disposed || process.platform !== 'darwin' || !nativeOutputBinary) return;
    try {
      const child = spawn(
        nativeOutputBinary,
        ['--watch-macos-default-output', MACOS_HAL_DEFAULT_UID],
        { stdio: ['pipe', 'pipe', 'ignore'], shell: false },
      );
      watcher = child;
      let lineBuf = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        if (disposed) return;
        lineBuf += chunk.toString('utf8');
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() ?? '';
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith('{')) continue;
          try {
            const parsed = JSON.parse(line) as {
              present?: boolean;
              isDefaultOutput?: boolean;
              defaultOutputUid?: string;
              sampleRate?: number;
            };
            const present = Boolean(parsed.present);
            const isDefault = Boolean(parsed.isDefaultOutput);
            onStatusChange?.({
              platform: 'darwin',
              state: !present
                ? bundledDriverPath
                  ? 'bundled-uninstalled'
                  : 'not-installed'
                : isDefault
                  ? 'installed-active'
                  : 'installed-idle',
              ...(bundledDriverPath ? { bundledDriverPath } : {}),
              coreAudioPresent: present,
              isDefaultOutput: isDefault,
              ...(parsed.defaultOutputUid ? { defaultOutputUid: parsed.defaultOutputUid } : {}),
              ...(typeof parsed.sampleRate === 'number' ? { sampleRate: parsed.sampleRate } : {}),
              checkedAtMs: Date.now(),
            });
          } catch {
            // Ignore malformed watcher lines
          }
        }
      });
      child.on('exit', () => {
        if (watcher === child) watcher = undefined;
        if (!disposed) {
          respawnTimer = setTimeout(startDarwinWatcher, 1500);
          if (typeof (respawnTimer as { unref?: () => void }).unref === 'function') {
            (respawnTimer as { unref: () => void }).unref();
          }
        }
      });
    } catch {
      // Watcher unavailable
    }
  };
  startDarwinWatcher();

  return {
    ownsPicker: lease.acquired,
    initialStatus,
    dispose: async () => {
      disposed = true;
      if (respawnTimer) clearTimeout(respawnTimer);
      try {
        watcher?.stdin?.end();
        watcher?.kill('SIGTERM');
      } catch {
        // Already exited
      }
      await lifecycle.stopLinuxRuntime().catch(() => undefined);
      await lease.release().catch(() => undefined);
    },
  };
}

/**
 * Streams real Float32LE PCM directly from the macOS HausAudio virtual driver
 * (`haus-media-output --capture-driver com.haus.audio.device.default`) in 20ms chunks
 * to an active Hub route without touching microphone input.
 */
export function startDesktopMacosHalUplink(input: {
  readonly routeId: string;
  readonly hubTarget: () => { readonly url: string; readonly token: string } | null;
  readonly onError?: (err: unknown) => void;
  readonly onDiagnostics?: (diagnostics: NativeDriverPcmDiagnostics) => void;
}): () => void {
  const { nativeOutputBinary } = resolveDesktopMediaArtifactPaths();
  return startSystemAudioNativeUplink({
    routeId: input.routeId,
    driverUid: MACOS_HAL_DEFAULT_UID,
    nativeOutputBinary,
    batchMs: 20,
    maxQueuedBatches: 3,
    hubTarget: input.hubTarget,
    onError: input.onError,
    onDiagnostics: input.onDiagnostics,
  });
}

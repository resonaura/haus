/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizeBluetoothAddress } from '@haus/core/media';
import type { LinuxExecRunner } from '../system-audio/linux-runtime.js';

const execFileAsync = promisify(execFile);

function defaultExec(file: string, args: readonly string[]) {
  return execFileAsync(file, [...args], { timeout: 5000 });
}

export interface DiscoveredLinuxBluetoothSource {
  readonly backend: 'pipewire' | 'pulseaudio';
  readonly nodeName: string;
  readonly address?: string;
  readonly sampleRate: number;
  readonly channels: number;
}

export interface LinuxBluetoothCaptureOptions {
  readonly sourceAddress?: string;
  readonly explicitNodeName?: string;
  readonly preferredBackend?: 'pipewire' | 'pulseaudio';
  readonly sampleRate?: number;
  readonly channels?: number;
  readonly frameBlockSize?: number;
  readonly maxRestartAttempts?: number;
  readonly onAudioFrame: (
    interleavedFloat32: Float32Array,
    sampleRate: number,
    channels: number,
    ptsUs: number,
  ) => Promise<void> | void;
  readonly onStateChange?: (state: LinuxBluetoothCaptureState) => void;
  readonly execRunner?: LinuxExecRunner;
  readonly spawnImpl?: (
    command: string,
    args: readonly string[],
    options: { readonly stdio: ['ignore', 'pipe', 'pipe'] },
  ) => ChildProcess;
}

export interface LinuxBluetoothCaptureState {
  readonly running: boolean;
  readonly backend?: 'pipewire' | 'pulseaudio';
  readonly nodeName?: string;
  readonly sampleRate: number;
  readonly channels: number;
  readonly framesCaptured: number;
  readonly restartCount: number;
  readonly suspended: boolean;
  readonly lastError?: string;
}

function normalizeAddrPattern(address: string): string {
  return normalizeBluetoothAddress(address).replaceAll(':', '_').toUpperCase();
}

/**
 * Parses `pw-dump` JSON output to locate an active incoming Bluetooth A2DP sink capture source
 * (`bluez_input.*`, media.class `Stream/Input/Audio` or `Audio/Source`).
 */
export function findBluezInputNodeFromPwDump(
  pwDumpJson: string,
  sourceAddress?: string,
): DiscoveredLinuxBluetoothSource | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(pwDumpJson);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const addrToken = sourceAddress ? normalizeAddrPattern(sourceAddress) : undefined;

  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const info = rec.info as Record<string, unknown> | undefined;
    const props = (info?.props ?? {}) as Record<string, unknown>;
    const nodeName = String(props['node.name'] ?? '');
    if (!nodeName.startsWith('bluez_input.')) continue;
    if (addrToken && !nodeName.toUpperCase().includes(addrToken)) continue;

    const rate = Number(props['audio.rate'] ?? props['clock.rate'] ?? 48000) || 48000;
    const channels = Number(props['audio.channels'] ?? 2) || 2;
    const macMatch = /bluez_input\.([0-9A-Fa-f_]{17})/.exec(nodeName);
    return {
      backend: 'pipewire',
      nodeName,
      address: macMatch?.[1]?.replaceAll('_', ':').toUpperCase(),
      sampleRate: rate,
      channels: Math.max(1, Math.min(2, channels)),
    };
  }
  return undefined;
}

/**
 * Parses `pactl list short sources` output to find a PulseAudio `bluez_source.*` / `bluez_input.*` node.
 */
export function findBluezInputNodeFromPactl(
  pactlOut: string,
  sourceAddress?: string,
): DiscoveredLinuxBluetoothSource | undefined {
  const addrToken = sourceAddress ? normalizeAddrPattern(sourceAddress) : undefined;
  for (const line of pactlOut.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    const name = parts[1] ?? '';
    if (!name.startsWith('bluez_source.') && !name.startsWith('bluez_input.')) continue;
    if (name.endsWith('.monitor')) continue;
    if (addrToken && !name.toUpperCase().includes(addrToken)) continue;

    const rateMatch = /(\d+)Hz/i.exec(line);
    const chMatch = /(\d+)ch/i.exec(line);
    const macMatch = /bluez_(?:source|input)\.([0-9A-Fa-f_]{17})/.exec(name);
    return {
      backend: 'pulseaudio',
      nodeName: name,
      address: macMatch?.[1]?.replaceAll('_', ':').toUpperCase(),
      sampleRate: rateMatch ? Number(rateMatch[1]) : 48000,
      channels: chMatch ? Math.max(1, Math.min(2, Number(chMatch[1]))) : 2,
    };
  }
  return undefined;
}

/**
 * Real Linux OS Bluetooth A2DP sink PCM capture data plane.
 * Discovers the active PipeWire (`bluez_input.*`) or PulseAudio (`bluez_source.*`) incoming
 * Bluetooth stream, captures raw Float32LE PCM via `pw-record` / `parec` (without routing to
 * the Hub's default physical speaker), and feeds monotonic PCM blocks into `HubBluetoothAudioReceiver`.
 */
export class LinuxBluetoothSinkCapture {
  private child?: ChildProcess;
  private stopped = true;
  private running = false;
  private suspended = false;
  private backend?: 'pipewire' | 'pulseaudio';
  private nodeName?: string;
  private sampleRate: number;
  private channels: number;
  private framesCaptured = 0;
  private restartCount = 0;
  private lastError?: string;
  private restartTimer?: ReturnType<typeof setTimeout>;
  private pendingBytes: Buffer = Buffer.alloc(0);

  constructor(private readonly options: LinuxBluetoothCaptureOptions) {
    this.sampleRate = options.sampleRate ?? 48000;
    this.channels = options.channels ?? 2;
  }

  state(): LinuxBluetoothCaptureState {
    return {
      running: this.running,
      backend: this.backend,
      nodeName: this.nodeName,
      sampleRate: this.sampleRate,
      channels: this.channels,
      framesCaptured: this.framesCaptured,
      restartCount: this.restartCount,
      suspended: this.suspended,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  private emitState(): void {
    this.options.onStateChange?.(this.state());
  }

  async resolveSourceNode(): Promise<DiscoveredLinuxBluetoothSource | undefined> {
    if (this.options.explicitNodeName) {
      return {
        backend: this.options.preferredBackend ?? 'pipewire',
        nodeName: this.options.explicitNodeName,
        address: this.options.sourceAddress,
        sampleRate: this.sampleRate,
        channels: this.channels,
      };
    }
    const execRunner = this.options.execRunner ?? defaultExec;
    if (!this.options.preferredBackend || this.options.preferredBackend === 'pipewire') {
      const pw = await execRunner('pw-dump', []).catch(() => ({ stdout: '', stderr: '' }));
      const found = findBluezInputNodeFromPwDump(pw.stdout, this.options.sourceAddress);
      if (found) return found;
    }
    if (!this.options.preferredBackend || this.options.preferredBackend === 'pulseaudio') {
      const pa = await execRunner('pactl', ['list', 'short', 'sources']).catch(() => ({
        stdout: '',
        stderr: '',
      }));
      const found = findBluezInputNodeFromPactl(pa.stdout, this.options.sourceAddress);
      if (found) return found;
    }
    return undefined;
  }

  async start(): Promise<LinuxBluetoothCaptureState> {
    this.stopped = false;
    this.lastError = undefined;
    const discovered = await this.resolveSourceNode();
    if (!discovered) {
      this.lastError = 'bluez_input_source_not_found';
      this.emitState();
      throw new Error('bluez_input_source_not_found');
    }

    this.backend = discovered.backend;
    this.nodeName = discovered.nodeName;
    this.sampleRate = discovered.sampleRate;
    this.channels = discovered.channels;
    this.spawnCaptureProcess(discovered);
    return this.state();
  }

  private spawnCaptureProcess(source: DiscoveredLinuxBluetoothSource): void {
    if (this.stopped) return;
    const cmd = source.backend === 'pipewire' ? 'pw-record' : 'parec';
    const args =
      source.backend === 'pipewire'
        ? [
            `--target=${source.nodeName}`,
            '--format=f32',
            `--rate=${source.sampleRate}`,
            `--channels=${source.channels}`,
            '--raw',
            '-',
          ]
        : [
            `--device=${source.nodeName}`,
            '--format=float32le',
            `--rate=${source.sampleRate}`,
            `--channels=${source.channels}`,
            '--raw',
          ];

    const spawnFn =
      this.options.spawnImpl ??
      ((c: string, a: readonly string[], o: { readonly stdio: ['ignore', 'pipe', 'pipe'] }) =>
        spawn(c, [...a], o));

    const child = spawnFn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    this.running = true;
    this.suspended = false;
    this.pendingBytes = Buffer.alloc(0);
    this.emitState();

    const blockFrames = Math.max(128, this.options.frameBlockSize ?? 960);
    const blockBytes = blockFrames * source.channels * 4;

    child.stdout?.on('data', (chunk: Buffer) => {
      if (this.stopped) return;
      this.suspended = false;
      this.pendingBytes =
        this.pendingBytes.length === 0 ? chunk : Buffer.concat([this.pendingBytes, chunk]);
      while (this.pendingBytes.length >= blockBytes) {
        const slice = this.pendingBytes.subarray(0, blockBytes);
        this.pendingBytes = this.pendingBytes.subarray(blockBytes);
        const f32 = new Float32Array(blockFrames * source.channels);
        for (let i = 0; i < f32.length; i++) {
          f32[i] = slice.readFloatLE(i * 4);
        }
        const ptsUs = Math.round(
          (this.framesCaptured / Math.max(1, source.sampleRate)) * 1_000_000,
        );
        this.framesCaptured += blockFrames;
        void Promise.resolve(
          this.options.onAudioFrame(f32, source.sampleRate, source.channels, ptsUs),
        ).catch(() => undefined);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const msg = chunk.toString('utf8').trim();
      if (/suspend/i.test(msg)) {
        this.suspended = true;
        this.emitState();
      }
    });

    child.once('error', (err) => {
      this.lastError = err.message;
      this.running = false;
      this.emitState();
    });

    child.once('close', (code) => {
      this.child = undefined;
      this.running = false;
      if (this.stopped) {
        this.emitState();
        return;
      }
      this.lastError = `bt_capture_exited:${code ?? 'signal'}`;
      const maxRestarts = this.options.maxRestartAttempts ?? 3;
      if (this.restartCount < maxRestarts) {
        this.restartCount += 1;
        this.emitState();
        this.restartTimer = setTimeout(
          () => {
            if (this.stopped) return;
            void this.resolveSourceNode()
              .then((next) => {
                if (next && !this.stopped) this.spawnCaptureProcess(next);
              })
              .catch(() => undefined);
          },
          Math.min(2000, 250 * this.restartCount),
        );
        this.restartTimer.unref();
      } else {
        this.emitState();
      }
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
    }
    const child = this.child;
    this.child = undefined;
    this.running = false;
    this.pendingBytes = Buffer.alloc(0);
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise<void>((res) => {
        const t = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
          res();
        }, 800);
        child.once('close', () => {
          clearTimeout(t);
          res();
        });
      });
    }
    this.emitState();
  }
}

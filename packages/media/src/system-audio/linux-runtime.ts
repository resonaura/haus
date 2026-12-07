/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';
import {
  buildLinuxVirtualSinkCommand,
  detectLinuxAudioCapabilities,
  type DetectedLinuxAudioCapabilities,
  type LinuxVirtualSinkSpec,
} from './linux.js';

const execFileAsync = promisify(execFile);

export type LinuxExecRunner = (
  file: string,
  args: readonly string[],
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

export interface LinuxVirtualSinkSession {
  readonly spec: LinuxVirtualSinkSpec;
  readonly backend: DetectedLinuxAudioCapabilities['primaryBackend'];
  readonly monitorSourceName: string;
  readonly pcmStream: Readable;
  stop(): Promise<void>;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function defaultExec(file: string, args: readonly string[]) {
  return execFileAsync(file, [...args], { timeout: 10_000 });
}

export async function probeHostLinuxAudioCapabilities(
  runExec: LinuxExecRunner = defaultExec,
): Promise<DetectedLinuxAudioCapabilities> {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const runtimeDir = process.env.XDG_RUNTIME_DIR ?? `/run/user/${uid}`;
  const [
    hasPipeWireSocket,
    hasPulseSocket,
    hasAlsaCards,
    hasSndAloop,
    hasSystemdUser,
    hasOpenRc,
    hasRunit,
    hasMusl,
    osRelease,
    pactlInfo,
    wpctlRes,
    jackRes,
  ] = await Promise.all([
    exists(`${runtimeDir}/pipewire-0`),
    exists(`${runtimeDir}/pulse/native`),
    exists('/proc/asound/cards'),
    exists('/sys/module/snd_aloop'),
    exists('/run/systemd/system'),
    exists('/sbin/openrc-run'),
    exists('/etc/runit'),
    exists('/lib/ld-musl-x86_64.so.1').then(
      async (x64) => x64 || (await exists('/lib/ld-musl-aarch64.so.1')),
    ),
    readFile('/etc/os-release', 'utf8').catch(() => ''),
    runExec('pactl', ['info']).catch(() => ({ stdout: '', stderr: '' })),
    runExec('wpctl', ['status']).catch(() => ({ stdout: '', stderr: '' })),
    runExec('jack_lsp', []).catch(() => ({ stdout: '', stderr: '' })),
  ]);

  const distroMatch = /^ID=([^\n\r]+)/m.exec(osRelease);
  const distroId = distroMatch?.[1]?.replaceAll('"', '').trim().toLowerCase();
  const serverMatch = /Server Name:\s*([^\n\r]+)/i.exec(pactlInfo.stdout);

  return detectLinuxAudioCapabilities({
    arch: process.arch,
    distroId,
    env: process.env,
    hasPipeWireSocket,
    pactlServerName: serverMatch?.[1]?.trim(),
    hasWirePlumber: wpctlRes.stdout.length > 0,
    hasPulseSocket,
    hasAlsaCards,
    hasSndAloop,
    hasJackServer: jackRes.stdout.length > 0,
    hasSystemdUser,
    hasOpenRc,
    hasRunit,
    hasMuslLoader: hasMusl,
  });
}

/**
 * Starts a real PipeWire / PulseAudio / JACK virtual audio sink + `.monitor` float32le PCM capture
 * stream on Linux hosts without requiring root privileges or out-of-tree kernel modules.
 */
export async function startLinuxVirtualSinkSession(
  spec: LinuxVirtualSinkSpec,
  deps?: {
    readonly capabilities?: DetectedLinuxAudioCapabilities;
    readonly runExec?: LinuxExecRunner;
    readonly spawnProc?: typeof spawn;
  },
): Promise<LinuxVirtualSinkSession> {
  const runExec = deps?.runExec ?? defaultExec;
  const spawnProc = deps?.spawnProc ?? spawn;
  const caps = deps?.capabilities ?? (await probeHostLinuxAudioCapabilities(runExec));
  if (caps.primaryBackend === 'none') {
    throw new Error('no_supported_linux_audio_backend');
  }

  const sinkPlan = buildLinuxVirtualSinkCommand(caps.primaryBackend, spec);
  const sinkNodeName = sinkPlan.monitorSourceName.replace(/\.monitor$/, '');
  let loadedModuleId: string | undefined;
  let pipewireNodeId: string | undefined;

  // Deduplication guard: never create a duplicate virtual sink across native PipeWire / PulseAudio-compat
  let sinkAlreadyRegistered = false;
  if (caps.primaryBackend === 'pipewire') {
    const existingNodes = await runExec('pw-cli', ['ls', 'Node']).catch(() => ({
      stdout: '',
      stderr: '',
    }));
    sinkAlreadyRegistered =
      existingNodes.stdout.includes(sinkNodeName) || existingNodes.stdout.includes(spec.sinkId);
  } else if (caps.primaryBackend === 'pulseaudio') {
    const existingSinks = await runExec('pactl', ['list', 'short', 'sinks']).catch(() => ({
      stdout: '',
      stderr: '',
    }));
    sinkAlreadyRegistered =
      existingSinks.stdout.includes(sinkNodeName) || existingSinks.stdout.includes(spec.sinkId);
  }

  if (!sinkAlreadyRegistered && sinkPlan.command && sinkPlan.args) {
    const res = await runExec(sinkPlan.command, sinkPlan.args);
    if (caps.primaryBackend === 'pulseaudio') {
      loadedModuleId = res.stdout.trim();
    } else if (caps.primaryBackend === 'pipewire') {
      const idMatch = /\bid:\s*(\d+)/.exec(res.stdout) ?? /^(\d+)\b/.exec(res.stdout.trim());
      pipewireNodeId = idMatch?.[1];
    }
  }

  let captureProc: ChildProcess | undefined;
  if (caps.primaryBackend === 'pipewire') {
    // Native PipeWire capture path (no PulseAudio compatibility assumption required)
    captureProc = spawnProc(
      'pw-record',
      [
        `--target=${sinkPlan.monitorSourceName}`,
        '--format=f32',
        `--rate=${spec.sampleRate}`,
        `--channels=${spec.channels}`,
        '-',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    );
  } else if (caps.primaryBackend === 'pulseaudio') {
    captureProc = spawnProc(
      'parec',
      [
        `--device=${sinkPlan.monitorSourceName}`,
        '--format=float32le',
        `--rate=${spec.sampleRate}`,
        `--channels=${spec.channels}`,
        '--latency-msec=20',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    );
  } else {
    // Dedicated native JACK or ALSA loopback capture path (never assumes PulseAudio monitor)
    captureProc = spawnProc(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        caps.primaryBackend === 'jack' ? 'jack' : 'alsa',
        '-i',
        sinkPlan.monitorSourceName,
        '-f',
        'f32le',
        '-ar',
        String(spec.sampleRate),
        '-ac',
        String(spec.channels),
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    );
  }

  if (!captureProc.stdout) {
    captureProc.kill('SIGTERM');
    throw new Error('linux_virtual_sink_capture_stdout_missing');
  }

  let stopped = false;
  return {
    spec,
    backend: caps.primaryBackend,
    monitorSourceName: sinkPlan.monitorSourceName,
    pcmStream: captureProc.stdout,
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      captureProc.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (!captureProc.killed) captureProc.kill('SIGKILL');
      if (loadedModuleId) {
        await runExec('pactl', ['unload-module', loadedModuleId]).catch(() => undefined);
      }
      if (pipewireNodeId) {
        await runExec('pw-cli', ['destroy', pipewireNodeId]).catch(() => undefined);
      }
    },
  };
}

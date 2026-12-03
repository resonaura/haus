/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export type LinuxAudioBackend = 'pipewire' | 'pulseaudio' | 'alsa' | 'jack' | 'none';
export type LinuxInitSystem = 'systemd' | 'openrc' | 'runit' | 's6' | 'sysvinit' | 'unknown';
export type LinuxDisplaySession = 'wayland' | 'x11' | 'headless';
export type LinuxLibcKind = 'glibc' | 'musl';

export interface LinuxEnvironmentProbeInput {
  readonly arch: string;
  readonly distroId?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly hasPipeWireSocket: boolean;
  readonly pactlServerName?: string;
  readonly hasWirePlumber: boolean;
  readonly hasPulseSocket: boolean;
  readonly hasAlsaCards: boolean;
  readonly hasSndAloop: boolean;
  readonly hasJackServer: boolean;
  readonly hasSystemdUser: boolean;
  readonly hasOpenRc: boolean;
  readonly hasRunit: boolean;
  readonly hasMuslLoader: boolean;
}

export interface DetectedLinuxAudioCapabilities {
  readonly primaryBackend: LinuxAudioBackend;
  readonly availableBackends: readonly LinuxAudioBackend[];
  readonly wirePlumberManaged: boolean;
  readonly initSystem: LinuxInitSystem;
  readonly displaySession: LinuxDisplaySession;
  readonly libc: LinuxLibcKind;
  readonly arch: string;
  readonly distroId: string;
  readonly requiresKernelModule: false;
}

/**
 * Portable Linux audio environment detector across Debian, Ubuntu, Fedora, RHEL, Arch, CachyOS,
 * Manjaro, openSUSE, Alpine, NixOS, Gentoo, Void, Slackware, and Raspberry Pi OS (`glibc` & `musl`).
 * Never assumes Ubuntu, GNOME, Wayland, or `systemd`!
 */
export function detectLinuxAudioCapabilities(
  probe: LinuxEnvironmentProbeInput,
): DetectedLinuxAudioCapabilities {
  const available: LinuxAudioBackend[] = [];
  const serverLower = (probe.pactlServerName ?? '').toLowerCase();
  const pipewireActive = probe.hasPipeWireSocket || serverLower.includes('pipewire');

  if (pipewireActive) available.push('pipewire');
  if (probe.hasPulseSocket || (serverLower.includes('pulseaudio') && !pipewireActive)) {
    available.push('pulseaudio');
  }
  if (probe.hasJackServer) available.push('jack');
  if (probe.hasAlsaCards || probe.hasSndAloop) available.push('alsa');

  const primaryBackend: LinuxAudioBackend = available[0] ?? 'none';

  const initSystem: LinuxInitSystem = probe.hasSystemdUser
    ? 'systemd'
    : probe.hasOpenRc
      ? 'openrc'
      : probe.hasRunit
        ? 'runit'
        : 'unknown';

  const displaySession: LinuxDisplaySession = probe.env.WAYLAND_DISPLAY
    ? 'wayland'
    : probe.env.DISPLAY
      ? 'x11'
      : 'headless';

  return {
    primaryBackend,
    availableBackends: available,
    wirePlumberManaged: pipewireActive && probe.hasWirePlumber,
    initSystem,
    displaySession,
    libc: probe.hasMuslLoader ? 'musl' : 'glibc',
    arch: probe.arch,
    distroId: probe.distroId?.toLowerCase() ?? 'linux',
    requiresKernelModule: false,
  };
}

export interface LinuxVirtualSinkSpec {
  readonly sinkId: string;
  readonly displayName: string;
  readonly channels: number;
  readonly sampleRate: number;
}

const CHANNEL_POSITIONS_BY_COUNT: Readonly<Record<number, string>> = {
  1: 'MONO',
  2: 'FL,FR',
  4: 'FL,FR,RL,RR',
  6: 'FL,FR,FC,LFE,SL,SR',
  8: 'FL,FR,FC,LFE,SL,SR,RL,RR',
  12: 'FL,FR,FC,LFE,SL,SR,RL,RR,TFL,TFR,TRL,TRR',
};

function sanitizeSinkToken(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean ? `haus_${clean}` : 'haus_audio';
}

/**
 * Generates backend-appropriate virtual audio sink creation arguments without requiring kernel modules.
 */
export function buildLinuxVirtualSinkCommand(
  backend: LinuxAudioBackend,
  spec: LinuxVirtualSinkSpec,
): {
  readonly command?: string;
  readonly args?: readonly string[];
  readonly alsaAsoundrcSnippet?: string;
  readonly monitorSourceName: string;
} {
  const nodeName = spec.sinkId === 'default' ? 'haus_audio' : sanitizeSinkToken(spec.sinkId);
  const positions = CHANNEL_POSITIONS_BY_COUNT[spec.channels] ?? 'FL,FR';

  switch (backend) {
    case 'pipewire':
      return {
        command: 'pw-cli',
        args: [
          'create-node',
          'adapter',
          `{ factory.name=support.null-audio-sink node.name="${nodeName}" node.description="${spec.displayName.replaceAll('"', '')}" media.class=Audio/Sink audio.rate=${spec.sampleRate} audio.channels=${spec.channels} audio.position=[ ${positions.replaceAll(',', ' ')} ] object.linger=true }`,
        ],
        monitorSourceName: `${nodeName}.monitor`,
      };

    case 'pulseaudio': {
      const escapedDesc = spec.displayName.replaceAll('"', '').replaceAll(' ', '\\ ');
      return {
        command: 'pactl',
        args: [
          'load-module',
          'module-null-sink',
          `sink_name=${nodeName}`,
          `rate=${spec.sampleRate}`,
          `channels=${spec.channels}`,
          `sink_properties=device.description="${escapedDesc}"`,
        ],
        monitorSourceName: `${nodeName}.monitor`,
      };
    }

    case 'jack':
      return {
        command: 'jack_load',
        args: [nodeName, 'audioadapter', `-i "-C ${spec.channels} -r ${spec.sampleRate}"`],
        monitorSourceName: `${nodeName}:capture_1`,
      };

    case 'alsa':
    default: {
      const fifoPath = `/run/user/$UID/haus/${nodeName}.pcm`;
      return {
        alsaAsoundrcSnippet: [
          `pcm.${nodeName} {`,
          '  type plug',
          '  slave {',
          `    pcm { type file file "${fifoPath}" format "raw" }`,
          `    rate ${spec.sampleRate}`,
          `    channels ${spec.channels}`,
          '    format S16_LE',
          '  }',
          `  hint { show on description "${spec.displayName.replaceAll('"', '')}" }`,
          '}',
        ].join('\n'),
        monitorSourceName: fifoPath,
      };
    }
  }
}

/**
 * Generates portable service definitions for `systemd --user`, `OpenRC`, and `runit`
 * so Haus Audio runs reliably across systemd and non-systemd Linux distributions alike.
 */
export function generateLinuxServiceDefinition(
  initSystem: LinuxInitSystem,
  binaryPath: string,
): { readonly pathHint: string; readonly content: string } {
  switch (initSystem) {
    case 'openrc':
      return {
        pathHint: '/etc/init.d/haus-audio',
        content: [
          '#!/sbin/openrc-run',
          'name="Haus Audio Helper"',
          `command="${binaryPath}"`,
          'command_args="--daemon"',
          'command_background="yes"',
          'pidfile="/run/${RC_SVCNAME}.pid"',
          'depend() {',
          '  need localmount',
          '  after sound alsasound',
          '}',
        ].join('\n'),
      };
    case 'runit':
      return {
        pathHint: '/etc/sv/haus-audio/run',
        content: ['#!/bin/sh', 'exec 2>&1', `exec "${binaryPath}" --foreground`].join('\n'),
      };
    case 'systemd':
    default:
      return {
        pathHint: '~/.config/systemd/user/haus-audio.service',
        content: [
          '[Unit]',
          'Description=Haus Virtual System Audio Service',
          'After=pipewire.service pulseaudio.service sound.target',
          '',
          '[Service]',
          `ExecStart=${binaryPath} --foreground`,
          'Restart=on-failure',
          'RestartSec=2',
          '',
          '[Install]',
          'WantedBy=default.target',
        ].join('\n'),
      };
  }
}

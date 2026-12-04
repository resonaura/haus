/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  inspectWindowsVirtualAudioDriver,
  installWindowsVirtualAudioDriver,
  resolveMacosPrivilegeInstallCommand,
  startLinuxVirtualSinkSession,
  SystemAudioDriverLifecycle,
  uninstallWindowsVirtualAudioDriver,
  verifyMacosDriverBundleIntegrity,
  type LinuxAudioBackend,
} from '../../src/system-audio/index.js';

describe('System Audio Driver Lifecycle & Linux Runtime Sessions', () => {
  const bundles: string[] = [];
  const fixtureBundle = () => {
    const dir = mkdtempSync(join(tmpdir(), 'haus-driver-fixture-'));
    bundles.push(dir);
    const bundle = join(dir, 'HausAudio.driver');
    mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(join(bundle, 'Contents', 'Info.plist'), '<plist><dict/></plist>');
    writeFileSync(join(bundle, 'Contents', 'MacOS', 'HausAudio'), Buffer.alloc(4096));
    return bundle;
  };
  afterEach(() => {
    for (const dir of bundles.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  it('enforces explicit confirmation and transitions driver states on macOS probe/install/switch/restore', async () => {
    const execCalls: Array<{ file: string; args: readonly string[] }> = [];
    let installed = false;
    let defaultUid = 'BuiltInSpeakerDevice';
    const bundledDriverPath = fixtureBundle();

    const lifecycle = new SystemAudioDriverLifecycle({
      platform: 'darwin',
      nativeOutputBinary: '/mock/haus-media-output',
      bundledDriverPath,
      installedDriverPath: '/Library/Audio/Plug-Ins/HAL/HausAudio.driver',
      lockFilePath: join(tmpdir(), `haus-driver-lock-${process.pid}-${Date.now()}.lock`),
      fileExists: async (path) => {
        if (path === bundledDriverPath) return true;
        if (path === '/Library/Audio/Plug-Ins/HAL/HausAudio.driver') return installed;
        return false;
      },
      runExec: async (file, args) => {
        execCalls.push({ file, args });
        if (args[0] === '--probe-macos-hal') {
          return {
            stdout: JSON.stringify({
              present: installed,
              isDefaultOutput: defaultUid === 'com.haus.audio.device.default',
              defaultOutputUid: defaultUid,
              sampleRate: 48000,
            }),
            stderr: '',
          };
        }
        if (file === 'osascript' && args.join(' ').includes('HausAudio.driver')) {
          installed = true;
          return { stdout: '', stderr: '' };
        }
        if (args[0] === '--set-default-output' && args[1]) {
          defaultUid = args[1];
          return { stdout: '', stderr: '' };
        }
        return { stdout: '', stderr: '' };
      },
    });

    await expect(lifecycle.installDriver(false)).rejects.toThrow(
      'explicit_user_confirmation_required_for_driver_install',
    );

    const initial = await lifecycle.probeStatus();
    expect(initial.state).toBe('bundled-uninstalled');

    const afterInstall = await lifecycle.installDriver(true);
    expect(afterInstall.state).toBe('installed-idle');
    expect(afterInstall.coreAudioPresent).toBe(true);
    expect(execCalls.some((c) => c.file === 'osascript')).toBe(true);

    const active = await lifecycle.switchOsDefaultToHausAudio();
    expect(active.state).toBe('installed-active');
    expect(active.isDefaultOutput).toBe(true);
    expect(lifecycle.getSavedPreviousDefaultUid()).toBe('BuiltInSpeakerDevice');

    expect(await lifecycle.restorePreviousDefaultOutput()).toBe(true);
    expect(defaultUid).toBe('BuiltInSpeakerDevice');
  });

  it('quotes privilege install paths safely without unescaped injection', () => {
    const cmd = resolveMacosPrivilegeInstallCommand(
      "/Applications/Haus's App/HausAudio.driver",
      '/Library/Audio/Plug-Ins/HAL/HausAudio.driver',
    );
    expect(cmd).toContain("'\\''");
    expect(cmd).toContain('chown -R root:wheel');
    expect(cmd).toContain('launchctl kickstart -kp system/com.apple.audio.coreaudiod');
  });

  it.each<LinuxAudioBackend>(['pipewire', 'pulseaudio', 'jack'])(
    'spawns and cleanly tears down Linux %s virtual sink capture session',
    async (backend) => {
      const execLog: string[] = [];
      const mockProc = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        killed: boolean;
        kill: (sig?: string) => boolean;
      };
      mockProc.stdout = new PassThrough();
      mockProc.killed = false;
      mockProc.kill = () => {
        mockProc.killed = true;
        return true;
      };

      const session = await startLinuxVirtualSinkSession(
        { sinkId: 'living_room', displayName: 'Haus Living Room', channels: 2, sampleRate: 48000 },
        {
          capabilities: {
            primaryBackend: backend,
            availableBackends: [backend],
            wirePlumberManaged: backend === 'pipewire',
            initSystem: 'openrc',
            displaySession: 'wayland',
            libc: 'musl',
            arch: 'x64',
            distroId: 'alpine',
            requiresKernelModule: false,
          },
          runExec: async (file, args) => {
            execLog.push(`${file} ${args.join(' ')}`);
            if (file === 'pactl' && args[0] === 'load-module')
              return { stdout: '42\n', stderr: '' };
            if (file === 'pw-cli' && args[0] === 'create-node')
              return { stdout: 'id: 87\n', stderr: '' };
            return { stdout: '', stderr: '' };
          },
          spawnProc: vi
            .fn()
            .mockReturnValue(mockProc) as unknown as typeof import('node:child_process').spawn,
        },
      );

      expect(session.backend).toBe(backend);
      await session.stop();
      expect(mockProc.killed).toBe(true);
      if (backend === 'pulseaudio') {
        expect(execLog.some((c) => c === 'pactl unload-module 42')).toBe(true);
      } else if (backend === 'pipewire') {
        expect(execLog.some((c) => c === 'pw-cli destroy 87')).toBe(true);
      }
    },
  );

  it('deduplicates existing PipeWire and PulseAudio virtual sinks and uses backend-native capture commands', async () => {
    const execLog: string[] = [];
    const spawnCalls: Array<{ cmd: string; args: readonly string[] }> = [];
    const makeProc = () => {
      const p = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        killed: boolean;
        kill: () => boolean;
      };
      p.stdout = new PassThrough();
      p.killed = false;
      p.kill = () => {
        p.killed = true;
        return true;
      };
      return p;
    };

    const pwSession = await startLinuxVirtualSinkSession(
      { sinkId: 'haus_audio', displayName: 'Haus Audio', channels: 2, sampleRate: 48000 },
      {
        capabilities: {
          primaryBackend: 'pipewire',
          availableBackends: ['pipewire', 'pulseaudio'],
          wirePlumberManaged: true,
          initSystem: 'systemd',
          displaySession: 'wayland',
          libc: 'glibc',
          arch: 'x64',
          distroId: 'fedora',
          requiresKernelModule: false,
        },
        runExec: async (file, args) => {
          execLog.push(`${file} ${args.join(' ')}`);
          if (file === 'pw-cli' && args[0] === 'ls') {
            return {
              stdout: 'id 99, type PipeWire:Interface:Node\n\tnode.name = "haus_audio"\n',
              stderr: '',
            };
          }
          return { stdout: '', stderr: '' };
        },
        spawnProc: ((cmd: string, args: readonly string[]) => {
          spawnCalls.push({ cmd, args });
          return makeProc();
        }) as unknown as typeof import('node:child_process').spawn,
      },
    );

    expect(execLog.some((c) => c.includes('pw-cli create-node'))).toBe(false);
    expect(spawnCalls[0]?.cmd).toBe('pw-record');
    await pwSession.stop();
  });

  it('rolls back macOS HAL driver installation when CoreAudio does not register the new bundle', async () => {
    const osascriptCmds: string[] = [];
    const lifecycle = new SystemAudioDriverLifecycle({
      platform: 'darwin',
      nativeOutputBinary: '/mock/haus-media-output',
      bundledDriverPath: fixtureBundle(),
      installedDriverPath: '/Library/Audio/Plug-Ins/HAL/HausAudio.driver',
      lockFilePath: join(tmpdir(), `haus-rollback-lock-${process.pid}-${Date.now()}.lock`),
      verifyMaxAttempts: 4,
      verifyIntervalMs: 25,
      fileExists: async () => true,
      runExec: async (file, args) => {
        if (file === 'osascript') {
          osascriptCmds.push(args.join(' '));
          return { stdout: '', stderr: '' };
        }
        if (args[0] === '--probe-macos-hal') {
          // Simulate broken driver that fails to register with CoreAudio after install!
          return {
            stdout: JSON.stringify({
              present: false,
              isDefaultOutput: false,
              defaultOutputUid: 'BuiltInSpeakerDevice',
            }),
            stderr: '',
          };
        }
        return { stdout: '', stderr: '' };
      },
    });

    const result = await lifecycle.installDriver(true);
    expect(result.state).toBe('degraded');
    expect(result.coreAudioPresent).toBe(false);
    expect(result.lastError).toMatch(/rolled[_ ]back/i);
    expect(osascriptCmds.length).toBeGreaterThanOrEqual(2);
    expect(osascriptCmds.some((c) => c.includes('.backup'))).toBe(true);
  });

  it('validates Windows WaveRT driver install/detect/uninstall while strictly preserving Secure Boot', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'haus-win-drv-'));
    try {
      // Missing signed artifacts -> must refuse without disabling Secure Boot
      const missing = await installWindowsVirtualAudioDriver({
        driverDirectory: tmpDir,
        runner: async () => ({ stdout: '', stderr: '', exitCode: 1 }),
      });
      expect(missing.ok).toBe(false);
      expect(missing.status.secureBootPreserved).toBe(true);
      expect(missing.error).toContain('Secure Boot');

      // Provide signed .inf/.sys/.cat fixtures
      writeFileSync(join(tmpDir, 'HausAudioWaveRT.inf'), '; inf');
      writeFileSync(join(tmpDir, 'HausAudioWaveRT.sys'), 'sys');
      writeFileSync(join(tmpDir, 'HausAudioWaveRT.cat'), 'cat');

      let registered = false;
      const cmds: string[] = [];
      const runner = async (cmd: string, args: readonly string[]) => {
        cmds.push(`${cmd} ${args.join(' ')}`);
        if (cmd === 'pnputil' && args[0] === '/add-driver') {
          registered = true;
          return { stdout: 'Published Name: oem42.inf\n', stderr: '', exitCode: 0 };
        }
        if (cmd === 'pnputil' && args[0] === '/enum-drivers') {
          return {
            stdout: registered
              ? 'Published Name : oem42.inf\nOriginal Name : HausAudioWaveRT.inf\n'
              : '',
            stderr: '',
            exitCode: 0,
          };
        }
        if (cmd === 'sc' && args[0] === 'query') {
          return registered
            ? { stdout: 'STATE : 4 RUNNING\n', stderr: '', exitCode: 0 }
            : { stdout: '', stderr: 'not found', exitCode: 1060 };
        }
        if (cmd === 'pnputil' && args[0] === '/delete-driver') {
          registered = false;
          return { stdout: 'Deleted\n', stderr: '', exitCode: 0 };
        }
        return { stdout: '', stderr: '', exitCode: 0 };
      };

      const installed = await installWindowsVirtualAudioDriver({ driverDirectory: tmpDir, runner });
      expect(installed.ok).toBe(true);
      expect(installed.status.publishedInfName).toBe('oem42.inf');
      expect(installed.status.serviceState).toBe('running');

      const removed = await uninstallWindowsVirtualAudioDriver({ runner });
      expect(removed.ok).toBe(true);
      const after = await inspectWindowsVirtualAudioDriver({ runner });
      expect(after.driverInstalled).toBe(false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('verifies trusted driver-manifest.json SHA-256 and blocks privileged installation of tampered macOS driver bundles', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haus-manifest-trust-'));
    try {
      const bundle = join(dir, 'HausAudio.driver');
      mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true });
      const plist = Buffer.from('<plist version="1.0"><dict></dict></plist>', 'utf8');
      const bin = Buffer.alloc(8192, 0x42);
      writeFileSync(join(bundle, 'Contents', 'Info.plist'), plist);
      writeFileSync(join(bundle, 'Contents', 'MacOS', 'HausAudio'), bin);
      const manifestPath = join(dir, 'driver-manifest.json');
      writeFileSync(
        manifestPath,
        JSON.stringify({
          schemaVersion: 1,
          driverBinarySha256: createHash('sha256').update(bin).digest('hex'),
          driverPlistSha256: createHash('sha256').update(plist).digest('hex'),
          signingMode: 'ad-hoc-dev',
        }),
      );

      const clean = await verifyMacosDriverBundleIntegrity(bundle, undefined, manifestPath);
      expect(clean.validStructure).toBe(true);
      expect(clean.manifestVerified).toBe(true);

      // Tamper 1 byte in HausAudio Mach-O binary -> MUST reject before invoking osascript!
      bin[100] ^= 0xff;
      writeFileSync(join(bundle, 'Contents', 'MacOS', 'HausAudio'), bin);
      const tampered = await verifyMacosDriverBundleIntegrity(bundle, undefined, manifestPath);
      expect(tampered.validStructure).toBe(false);
      expect(tampered.reason).toBe('driver_manifest_digest_mismatch');

      let osascriptCalled = false;
      const lifecycle = new SystemAudioDriverLifecycle({
        platform: 'darwin',
        bundledDriverPath: bundle,
        installedDriverPath: join(dir, 'installed', 'HausAudio.driver'),
        lockFilePath: join(dir, 'install.lock'),
        runExec: async (file) => {
          if (file === 'osascript') osascriptCalled = true;
          return { stdout: '', stderr: '' };
        },
      });
      await expect(lifecycle.installDriver(true)).rejects.toThrow(
        'driver_manifest_digest_mismatch',
      );
      expect(osascriptCalled).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

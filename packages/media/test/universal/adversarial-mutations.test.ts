/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openAudioOutput } from '../../src/audio/output.js';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { executeControlledAudioMigration } from '../../src/migration/index.js';
import {
  CastV2DevReceiverServer,
  CastV2SenderClient,
  createOpenScreenDeveloperReceiverIdentity,
  FCastReceiverServer,
  FCastSenderClient,
} from '../../src/protocols/index.js';
import { AdaptiveClockFollower } from '../../src/sync/index.js';
import {
  acquireSingleOwnerPickerLease,
  SystemAudioDriverLifecycle,
} from '../../src/system-audio/index.js';

describe('Mandatory Adversarial Regression Matrix (Section 23 — Mutations #1-#5, #7-#8, #12, #16, #18-#19)', () => {
  it('Mutation #2: fails if native consumer receives zero or silent PCM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haus-mut2-'));
    const sinkPath = join(dir, 'out.f32');
    try {
      const ac = new AbortController();
      const output = await openAudioOutput(new MediaRuntime(), ac.signal, {
        sampleRate: 48_000,
        channels: 2,
        loopbackSinkPath: sinkPath,
      });
      output.volume(1.0);
      await output.start(0);
      const pcm = new Float32Array(2400 * 2);
      for (let i = 0; i < 2400; i++) {
        const s = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48_000);
        pcm[i * 2] = s;
        pcm[i * 2 + 1] = s;
      }
      await output.write({ time: 0, samples: new Uint8Array(pcm.buffer) });
      await output.end();
      await output.closed;

      const raw = readFileSync(sinkPath);
      expect(raw.byteLength).toBe(pcm.byteLength);
      const out = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
      let energy = 0;
      for (let i = 0; i < out.length; i++) energy += out[i]! * out[i]!;
      expect(Math.sqrt(energy / out.length)).toBeGreaterThan(0.3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Mutations #3, #4, #18, #19: detects fake install success, unregistered disk driver, broken rollback, and concurrent installer race', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haus-mut-drv-'));
    const lockPath = join(dir, 'install.lock');
    const bundledDriverPath = join(dir, 'HausAudio.driver');
    mkdirSync(join(bundledDriverPath, 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(join(bundledDriverPath, 'Contents', 'Info.plist'), '<plist><dict/></plist>');
    writeFileSync(join(bundledDriverPath, 'Contents', 'MacOS', 'HausAudio'), Buffer.alloc(4096));
    try {
      // Mutation #4: files exist on disk, CoreAudio says present: false -> MUST report degraded, never ready
      const unregistered = new SystemAudioDriverLifecycle({
        platform: 'darwin',
        nativeOutputBinary: '/mock/haus-media-output',
        bundledDriverPath,
        installedDriverPath: '/Library/Audio/Plug-Ins/HAL/HausAudio.driver',
        lockFilePath: lockPath,
        verifyMaxAttempts: 4,
        verifyIntervalMs: 25,
        fileExists: async () => true,
        runExec: async (_file, args) => {
          if (args[0] === '--probe-macos-hal') {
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
      const probe = await unregistered.probeStatus();
      expect(probe.state).toBe('degraded');
      expect(probe.coreAudioPresent).toBe(false);

      // Mutation #3 & #18: install must fail/degrade AND invoke rollback (.backup) when CoreAudio never registers
      const cmds: string[] = [];
      let releaseFirstInstall!: () => void;
      const firstStarted = new Promise<void>((r) => {
        releaseFirstInstall = r;
      });
      let unblockFirst!: () => void;
      const gate = new Promise<void>((r) => {
        unblockFirst = r;
      });

      let firstInstall = true;
      const racingRunner = async (file: string, args: readonly string[]) => {
        cmds.push(`${file} ${args.join(' ')}`);
        if (file === 'osascript' && firstInstall) {
          firstInstall = false;
          releaseFirstInstall();
          await gate;
        }
        if (args[0] === '--probe-macos-hal') {
          return {
            stdout: JSON.stringify({ present: false, isDefaultOutput: false }),
            stderr: '',
          };
        }
        return { stdout: '', stderr: '' };
      };

      const clientA = new SystemAudioDriverLifecycle({
        platform: 'darwin',
        nativeOutputBinary: '/mock/haus-media-output',
        bundledDriverPath,
        installedDriverPath: '/Library/Audio/Plug-Ins/HAL/HausAudio.driver',
        lockFilePath: lockPath,
        verifyMaxAttempts: 4,
        verifyIntervalMs: 25,
        fileExists: async () => true,
        runExec: racingRunner,
      });
      const clientB = new SystemAudioDriverLifecycle({
        platform: 'darwin',
        nativeOutputBinary: '/mock/haus-media-output',
        bundledDriverPath,
        installedDriverPath: '/Library/Audio/Plug-Ins/HAL/HausAudio.driver',
        lockFilePath: lockPath,
        verifyMaxAttempts: 4,
        verifyIntervalMs: 25,
        fileExists: async () => true,
        runExec: racingRunner,
      });

      const installA = clientA.installDriver(true);
      await Promise.race([
        firstStarted,
        installA.then(() => {
          throw new Error('install_did_not_reach_privileged_fixture_gate');
        }),
      ]);
      // Mutation #19: concurrent desktop client MUST be blocked by cross-process install lock!
      await expect(clientB.installDriver(true)).rejects.toThrow(
        /lockfile_busy|already_in_progress/i,
      );
      unblockFirst();

      const resA = await installA;
      expect(resA.coreAudioPresent).toBe(false);
      expect(resA.state).not.toBe('installed-idle');
      expect(resA.state).not.toBe('installed-active');
      expect(cmds.some((c) => c.includes('.backup'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Mutation #5: system audio picker lease guarantees exactly one desktop owner triggers picker on default switch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haus-mut5-'));
    const leasePath = join(dir, 'picker.lock');
    try {
      const electronLease = await acquireSingleOwnerPickerLease('electron', leasePath);
      const gpuiLease = await acquireSingleOwnerPickerLease('gpuix', leasePath);
      expect(electronLease.acquired).toBe(true);
      expect(gpuiLease.acquired).toBe(false);
      await electronLease.release();

      const gpuiAfter = await acquireSingleOwnerPickerLease('gpuix', leasePath);
      expect(gpuiAfter.acquired).toBe(true);
      await gpuiAfter.release();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Mutations #7 & #8: Cast LOAD and FCast Play MUST fail/error when media HTTP URL returns empty stream', async () => {
    const emptyHttp = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.end();
    });
    await new Promise<void>((r) => emptyHttp.listen(0, '127.0.0.1', () => r()));
    const emptyPort = (emptyHttp.address() as { port: number }).port;

    const castRx = new CastV2DevReceiverServer({
      friendlyName: 'Mut8 Cast',
      identity: createOpenScreenDeveloperReceiverIdentity('mut8'),
      onDecodedAudioFrame: () => undefined,
    });
    let fcastErrored = false;
    const fcastRx = new FCastReceiverServer({
      onDecodedAudioFrame: () => undefined,
      onPlaybackError: () => {
        fcastErrored = true;
      },
    });
    const [castBound, fcastBound] = await Promise.all([
      castRx.start(0, '127.0.0.1'),
      fcastRx.start(),
    ]);
    const castTx = new CastV2SenderClient({ host: '127.0.0.1', port: castBound.port });
    const fcastTx = new FCastSenderClient({ host: '127.0.0.1', port: fcastBound.port });

    try {
      await castTx.connect();
      const { transportId } = await castTx.launchAndWait();
      await expect(
        castTx.loadMedia({
          transportId,
          contentId: `http://127.0.0.1:${emptyPort}/empty.wav`,
          contentType: 'audio/wav',
        }),
      ).rejects.toThrow(/media_url_decoded_empty_audio|LOAD_FAILED/);

      await fcastTx.connect();
      fcastTx.play({ container: 'audio/wav', url: `http://127.0.0.1:${emptyPort}/empty.wav` });
      await new Promise((r) => setTimeout(r, 150));
      expect(fcastErrored).toBe(true);
    } finally {
      castTx.close();
      fcastTx.close();
      await Promise.all([
        castRx.stop(),
        fcastRx.stop(),
        new Promise<void>((r) => emptyHttp.close(() => r())),
      ]);
    }
  });

  it('Mutation #12: verifies clock drift compensation actually alters output PCM sample count', () => {
    const follower = new AdaptiveClockFollower(2, 48_000, 48_000);
    // Feed consistent +450 ppm drift observations
    for (let i = 0; i < 16; i++) {
      const localUs = i * 100_000;
      const remoteUs = Math.round(localUs * 1.00045);
      follower.ingestClockSample({
        t1ClientSendUs: localUs,
        t2ServerRecvUs: remoteUs + 500,
        t3ServerSendUs: remoteUs + 600,
        t4ClientRecvUs: localUs + 1100,
      });
    }
    const est = follower.currentEstimate();
    expect(Math.abs(est?.driftPpm ?? 0)).toBeGreaterThan(200);

    const input = new Float32Array(4800 * 2);
    for (let i = 0; i < 4800; i++) {
      const s = Math.sin((2 * Math.PI * 440 * i) / 48_000);
      input[i * 2] = s;
      input[i * 2 + 1] = s;
    }
    const compensated = follower.processDriftCompensated(input);
    expect(compensated.length).not.toBe(input.length);
  });

  it('Mutation #16: legacy audio migration rolls back automatically when replacement health check fails', async () => {
    const cmds: string[] = [];
    const result = await executeControlledAudioMigration({
      executor: {
        targetLabel: 'isolated-mock-host',
        exec: async (cmd) => {
          cmds.push(cmd);
          if (cmd.includes('hostname')) return { exitCode: 0, stdout: 'lab-hub\n', stderr: '' };
          if (cmd.includes('machine-id')) return { exitCode: 0, stdout: 'mach-123\n', stderr: '' };
          if (cmd.includes('is-active shairport-sync'))
            return { exitCode: 0, stdout: 'active\n', stderr: '' };
          if (cmd.includes('is-enabled shairport-sync'))
            return { exitCode: 0, stdout: 'enabled\n', stderr: '' };
          return { exitCode: 0, stdout: '', stderr: '' };
        },
      },
      verifyHausReplacement: async () => false,
    });

    expect(result.status).toBe('rolled-back');
    expect(result.verificationPassed).toBe(false);
    expect(cmds.some((c) => c.includes('systemctl start') && c.includes('shairport-sync'))).toBe(
      true,
    );
  });
});

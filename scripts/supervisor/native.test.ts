/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { canonical, type ReleaseInventory } from '../../packages/core/src/protocol/releases.ts';
import { reserveUpdateWriter } from '../../apps/hub/src/storage/updates/writer.ts';
import { hubInventory } from '../deploy/payload.ts';
import { devSigner, digest, enroll, rotateDev } from '../updates/trust.ts';
import { ProcessServiceController, SystemdServiceController } from './controllers.ts';
import { freePort, healthyHubScript, writeWorkspaceBundle } from './fixtures.ts';
import { NativeHubSupervisor } from './native.ts';
import {
  allowAutomaticRollback,
  assertSupportedBackend,
  SupervisorInterruptError,
} from './types.ts';
import { parseHubServiceUnit, readActivePointer, unpackWorkspaceArtifact } from './workspace.ts';

const tempDirs: string[] = [];
const controllers: ProcessServiceController[] = [];

afterEach(async () => {
  while (controllers.length) {
    const ctrl = controllers.pop();
    await ctrl?.stopAndFence(2000).catch(() => undefined);
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function makeTemp(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

async function bundleWithFiles(opts: {
  readonly repoDir: string;
  readonly signer: ReturnType<typeof devSigner>;
  readonly spec: ReleaseInventory;
  readonly sequence: number;
  readonly version: string;
  readonly now: number;
  readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
}): Promise<string> {
  return writeWorkspaceBundle({ ...opts, scratchDir: await makeTemp('haus-ws-') });
}

describe('P74-C2 native external supervisor', () => {
  it('gates unsupported OS backends, validates haus-hub.service, and forbids production auto-rollback', async () => {
    assert.throws(
      () => assertSupportedBackend('systemd', 'darwin', 'dev'),
      /systemd-requires-linux/,
    );
    assert.throws(
      () => assertSupportedBackend('launchd', 'linux', 'dev'),
      /launchd-requires-darwin/,
    );
    assert.throws(
      () => assertSupportedBackend('process', 'linux', 'production'),
      /process-dev-only/,
    );
    assert.throws(
      () => assertSupportedBackend('docker-compose', 'win32', 'dev'),
      /unsupported-platform/,
    );
    assert.throws(() => assertSupportedBackend('custom-proxy', 'linux', 'dev'), /unknown/);
    assert.doesNotThrow(() => assertSupportedBackend('systemd', 'linux', 'production'));
    assert.doesNotThrow(() => assertSupportedBackend('launchd', 'darwin', 'production'));

    assert.equal(allowAutomaticRollback('production', 'auto-dev', true), false);
    assert.equal(allowAutomaticRollback('production', 'manual', true), false);
    assert.equal(allowAutomaticRollback('dev', 'auto-dev', false), false);
    assert.equal(allowAutomaticRollback('dev', 'auto-dev', true), true);
    assert.throws(
      () => allowAutomaticRollback('production', 'auto', true),
      /production-auto-rollback-forbidden/,
    );

    const unitPath = resolve('apps/hub/deploy/haus-hub.service');
    const unit = parseHubServiceUnit(readFileSync(unitPath, 'utf8'));
    assert.equal(unit.type, 'simple');
    assert.equal(unit.noNewPrivileges, true);
    assert.throws(
      () => parseHubServiceUnit('[Service]\nType=simple\nExecStart=relative\n'),
      /invalid-systemd-unit/,
    );

    // Systemd controller rejects non-Linux host platform and validates unit file.
    assert.throws(
      () =>
        new SystemdServiceController({
          unitFilePath: unitPath,
          healthUrl: 'http://127.0.0.1:8790/health',
          platform: 'darwin',
        }),
      /systemd-requires-linux/,
    );
    const calls: string[][] = [];
    let unitActive = true;
    const systemd = new SystemdServiceController({
      unitFilePath: unitPath,
      healthUrl: 'http://127.0.0.1:1/health',
      platform: 'linux',
      runSystemctl: async (args) => {
        calls.push([...args]);
        if (args[0] === 'stop') unitActive = false;
        if (args[0] === 'start') unitActive = true;
        if (args[0] === 'is-active')
          return { stdout: unitActive ? 'active\n' : 'inactive\n', stderr: '' };
        if (args[0] === 'show') return { stdout: unitActive ? '4242\n' : '0\n', stderr: '' };
        return { stdout: '', stderr: '' };
      },
    });
    const fenced = await systemd.stopAndFence(500);
    assert.equal(fenced.fenced, true);
    assert.equal(fenced.previousPid, 4242);
    assert.equal(await systemd.isRunning(), false);
    assert.ok(calls.some((c) => c[0] === 'stop' && c[1] === 'haus-hub.service'));
  });

  it('rejects workspace traversal, corruption, missing dependencies, and incompatible runtimes', async () => {
    const dir = await makeTemp('haus-ws-bad-');
    const badFile = join(dir, 'evil.bin');
    const body = Buffer.from('x', 'utf8');
    const payload = Buffer.concat([
      Buffer.from(canonical({ path: '../escape.js', bytes: 1, sha256: digest(body) }) + '\n'),
      body,
    ]);
    const partSha = digest(payload);
    await writeFile(join(dir, partSha), payload);
    await assert.rejects(
      unpackWorkspaceArtifact(
        dir,
        {
          role: 'workspace',
          hardware: 'node-26',
          abi: 1,
          requires: [],
          securityVersion: 0,
          size: payload.length,
          sha256: partSha,
        },
        join(dir, 'out'),
      ),
      /unsafe-workspace-path/,
    );
    await rm(badFile, { force: true });

    const rootDir = await makeTemp('haus-sup-deps-');
    const keysDir = join(rootDir, 'keys');
    const repoDir = join(rootDir, 'repo');
    const secret = randomBytes(32);
    const now = Date.now();
    const cert = rotateDev(keysDir, secret, now);
    enroll(join(rootDir, 'enrolled.json'), cert, cert.root, 'dev', now);
    const signer = devSigner(keysDir, secret, now);
    const spec: ReleaseInventory = {
      ...hubInventory('deps'),
      target: { ...hubInventory('deps').target, runtime: 'node-99' },
      dependencies: [{ id: 'native-helper', version: '2.0.0' }],
    };
    const bundle = await bundleWithFiles({
      repoDir,
      signer,
      spec,
      sequence: 1,
      version: '0.3.76',
      now,
      files: [{ path: 'apps/hub/dist/main.js', content: healthyHubScript() }],
    });
    const port = await freePort();
    const ctrl = new ProcessServiceController({ rootDir, port });
    controllers.push(ctrl);
    const sup = new NativeHubSupervisor({
      rootDir,
      backend: 'process',
      currentInventory: spec,
      trust: () => cert,
      controller: ctrl,
      clock: () => now + 1000,
      hostRuntime: 'node-26',
      hostDependencies: {},
    });
    const op = await sup.apply(bundle);
    assert.equal(op.phase, 'rolled_back');
    assert.match(op.error ?? '', /incompatible-node-runtime/);
  });

  it('fences old child owner, pairs checkpoint across switch, verifies live /health build, and rolls back on build mismatch', async () => {
    const work = await makeTemp('haus-sup-live-');
    const rootDir = join(work, 'sup');
    const checkpointDir = join(work, 'checkpoints');
    const keysDir = join(work, 'keys');
    const repoDir = join(work, 'repo');
    const secret = randomBytes(32);
    let clockMs = Date.now() - 60_000;
    const cert = rotateDev(keysDir, secret, clockMs);
    enroll(join(work, 'enrolled.json'), cert, cert.root, 'dev', clockMs);
    const signer = devSigner(keysDir, secret, clockMs);
    const spec = hubInventory('local');
    const port = await freePort();
    const ctrl = new ProcessServiceController({ rootDir, port });
    controllers.push(ctrl);

    let fencedBeforeCheckpoint = false;
    let restoredVerified = false;
    const checkpointPort = {
      async checkpointAndSwitch(
        select: (cp: { path: string; catalog: string; vault: string }) => Promise<void>,
      ) {
        assert.equal(await ctrl.isRunning(), false);
        fencedBeforeCheckpoint = true;
        const cp = { path: checkpointDir, catalog: 'a'.repeat(64), vault: 'b'.repeat(64) };
        await select(cp);
        return cp;
      },
      async restoreCheckpoint(cp: { path: string; catalog: string; vault: string }) {
        return cp;
      },
      async verifyRestoredData(restoredPath: string) {
        restoredVerified = restoredPath === checkpointDir;
        return restoredVerified;
      },
    };

    const bundle1 = await bundleWithFiles({
      repoDir,
      signer,
      spec,
      sequence: 1,
      version: '0.3.76',
      now: clockMs,
      files: [{ path: 'apps/hub/dist/main.js', content: healthyHubScript() }],
    });

    const sup = new NativeHubSupervisor({
      rootDir,
      backend: 'process',
      currentInventory: spec,
      trust: () => cert,
      controller: ctrl,
      clock: () => (clockMs += 100),
      healthTimeoutMs: 4000,
    });
    const op1 = await sup.apply(bundle1);
    assert.equal(op1.phase, 'committed');
    const active1 = await readActivePointer(rootDir);
    assert.equal(active1?.version, '0.3.76');
    const health1 = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health1.buildId, op1.buildId);
    const pid1 = health1.pid;
    assert.equal(typeof pid1, 'number');

    // Replay is rejected.
    await assert.rejects(sup.apply(bundle1), /replay|sequence-or-epoch/);

    // Concurrent supervisor writer is excluded by TypeORM better-sqlite3 lock.
    const releaseLock = await reserveUpdateWriter(join(rootDir, 'supervisor.sqlite'));
    try {
      await assert.rejects(sup.apply(bundle1), /locked/);
    } finally {
      await releaseLock();
    }

    // Apply release #2 with C3 checkpoint paired across switch.
    const supWithCp = new NativeHubSupervisor({
      rootDir,
      backend: 'process',
      currentInventory: spec,
      trust: () => cert,
      controller: ctrl,
      checkpoint: checkpointPort,
      clock: () => (clockMs += 100),
      healthTimeoutMs: 4000,
    });
    const bundle2 = await bundleWithFiles({
      repoDir,
      signer,
      spec,
      sequence: 2,
      version: '0.3.77',
      now: clockMs,
      files: [{ path: 'apps/hub/dist/main.js', content: healthyHubScript() }],
    });
    const op2 = await supWithCp.apply(bundle2);
    assert.equal(op2.phase, 'committed');
    assert.equal(fencedBeforeCheckpoint, true);
    const health2 = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health2.buildId, op2.buildId);
    assert.notEqual(health2.pid, pid1);

    // Apply bad release #3 reporting wrong buildId -> auto-rollback restores release #2 + checkpoint.
    const bundle3Bad = await bundleWithFiles({
      repoDir,
      signer,
      spec,
      sequence: 3,
      version: '0.3.78',
      now: clockMs,
      files: [
        {
          path: 'apps/hub/dist/main.js',
          content: healthyHubScript({ wrongBuildId: 'spoofed-build' }),
        },
      ],
    });
    const op3 = await supWithCp.apply(bundle3Bad);
    assert.equal(op3.phase, 'rolled_back');
    assert.equal(restoredVerified, true);
    const healthAfterRollback = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(healthAfterRollback.buildId, op2.buildId);
    assert.equal((await readActivePointer(rootDir))?.releaseId, op2.releaseId);
  });

  it('recovers cleanly from crash before and after switch and honors manual rollback policy', async () => {
    const work = await makeTemp('haus-sup-recover-');
    const rootDir = join(work, 'sup');
    const keysDir = join(work, 'keys');
    const repoDir = join(work, 'repo');
    const secret = randomBytes(32);
    let clockMs = Date.now() - 60_000;
    const cert = rotateDev(keysDir, secret, clockMs);
    enroll(join(work, 'enrolled.json'), cert, cert.root, 'dev', clockMs);
    const signer = devSigner(keysDir, secret, clockMs);
    const spec = hubInventory('rec');
    const port = await freePort();
    const ctrl = new ProcessServiceController({ rootDir, port });
    controllers.push(ctrl);

    const b1 = await bundleWithFiles({
      repoDir,
      signer,
      spec,
      sequence: 1,
      version: '0.3.76',
      now: clockMs,
      files: [{ path: 'apps/hub/dist/main.js', content: healthyHubScript() }],
    });
    const baseSup = new NativeHubSupervisor({
      rootDir,
      backend: 'process',
      currentInventory: spec,
      trust: () => cert,
      controller: ctrl,
      clock: () => (clockMs += 100),
    });
    const op1 = await baseSup.apply(b1);
    assert.equal(op1.phase, 'committed');

    // Crash BEFORE switching (during fencing) -> recover restarts previous 0.3.76 safely.
    const bPreCrash = await bundleWithFiles({
      repoDir,
      signer,
      spec,
      sequence: 2,
      version: '0.3.77',
      now: clockMs,
      files: [{ path: 'apps/hub/dist/main.js', content: healthyHubScript() }],
    });
    const preCrashSup = new NativeHubSupervisor({
      rootDir,
      backend: 'process',
      currentInventory: spec,
      trust: () => cert,
      controller: ctrl,
      clock: () => (clockMs += 100),
      faultHook: (phase) => {
        if (phase === 'fencing') throw new SupervisorInterruptError(phase);
      },
    });
    await assert.rejects(preCrashSup.apply(bPreCrash), SupervisorInterruptError);
    const preRecovered = await new NativeHubSupervisor({
      rootDir,
      backend: 'process',
      currentInventory: spec,
      trust: () => cert,
      controller: ctrl,
      clock: () => (clockMs += 100),
    }).recover();
    assert.equal(preRecovered?.phase, 'rolled_back');
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/health`)).json()).version, '0.3.76');

    // Crash right after switching to release #2, before starting candidate.
    const b2 = await bundleWithFiles({
      repoDir,
      signer,
      spec,
      sequence: 2,
      version: '0.3.77',
      now: clockMs,
      files: [{ path: 'apps/hub/dist/main.js', content: healthyHubScript() }],
    });
    const crashingSup = new NativeHubSupervisor({
      rootDir,
      backend: 'process',
      currentInventory: spec,
      trust: () => cert,
      controller: ctrl,
      clock: () => (clockMs += 100),
      faultHook: (phase) => {
        if (phase === 'switching') throw new SupervisorInterruptError(phase);
      },
    });
    await assert.rejects(crashingSup.apply(b2), SupervisorInterruptError);
    assert.equal(await ctrl.isRunning(), false);

    // Fresh supervisor instance recovers and completes commit of release #2.
    const recoveredSup = new NativeHubSupervisor({
      rootDir,
      backend: 'process',
      currentInventory: spec,
      trust: () => cert,
      controller: ctrl,
      rollbackPolicy: 'manual',
      clock: () => (clockMs += 100),
    });
    const recOp = await recoveredSup.recover();
    assert.equal(recOp?.phase, 'committed');
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/health`)).json()).version, '0.3.77');

    // Under manual rollback policy, failing candidate enters recovery_required (no silent auto-rollback).
    const b3Crash = await bundleWithFiles({
      repoDir,
      signer,
      spec,
      sequence: 3,
      version: '0.3.78',
      now: clockMs,
      files: [{ path: 'apps/hub/dist/main.js', content: healthyHubScript({ crash: true }) }],
    });
    const op3 = await recoveredSup.apply(b3Crash);
    assert.equal(op3.phase, 'recovery_required');
    assert.equal(await ctrl.isRunning(), false);
    await assert.rejects(recoveredSup.apply(b3Crash), /supervisor-busy-or-recovery-required/);

    // Explicit authorized rollback restores 0.3.77 and proves health.
    const rb = await recoveredSup.rollback();
    assert.equal(rb.phase, 'rolled_back');
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/health`)).json()).version, '0.3.77');
  });
});

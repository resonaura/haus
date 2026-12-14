/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type {
  OsBackend,
  RunningHealthProbe,
  ServiceControllerPort,
  StagedRelease,
} from './types.ts';
import { assertSupportedBackend } from './types.ts';
import { parseHubServiceUnit, readActivePointer } from './workspace.ts';

const execFileAsync = promisify(execFile);

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

export async function probeHttpHealth(
  url: string,
  timeoutMs: number,
  expected?: { readonly version: string; readonly buildId: string; readonly releaseId: string },
): Promise<RunningHealthProbe> {
  const deadline = Date.now() + Math.max(200, timeoutMs);
  let lastError = 'health-timeout';
  while (Date.now() < deadline) {
    try {
      const remaining = Math.max(150, Math.min(2000, deadline - Date.now()));
      const res = await fetch(url, { signal: AbortSignal.timeout(remaining), redirect: 'error' });
      const text = await res.text();
      if (!res.ok) {
        lastError = 'http-' + res.status;
      } else {
        const body: unknown = JSON.parse(text);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          lastError = 'invalid-health-json';
        } else {
          const rec = body as Record<string, unknown>;
          const status = typeof rec.status === 'string' ? rec.status : undefined;
          const version = typeof rec.version === 'string' ? rec.version : undefined;
          const buildId = typeof rec.buildId === 'string' ? rec.buildId : undefined;
          const releaseId = typeof rec.releaseId === 'string' ? rec.releaseId : undefined;
          const entrypointSha256 =
            typeof rec.entrypointSha256 === 'string' ? rec.entrypointSha256 : undefined;
          const pid = typeof rec.pid === 'number' ? rec.pid : undefined;
          const identityMatch =
            !expected ||
            (version === expected.version &&
              buildId === expected.buildId &&
              releaseId === expected.releaseId);
          if (status === 'ok' && identityMatch) {
            return { ok: true, status, version, buildId, releaseId, entrypointSha256, pid };
          }
          lastError = status !== 'ok' ? 'unhealthy-status' : 'build-identity-mismatch';
          if (status === 'ok' && !identityMatch) {
            return {
              ok: false,
              status,
              version,
              buildId,
              releaseId,
              entrypointSha256,
              pid,
              error: lastError,
            };
          }
        }
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'health-request-failed';
    }
    await delay(Math.min(100, Math.max(20, deadline - Date.now())));
  }
  return { ok: false, error: lastError };
}

export interface ProcessControllerOptions {
  readonly rootDir: string;
  readonly port: number;
  readonly host?: string;
  readonly nodeBinary?: string;
  readonly extraEnv?: Readonly<Record<string, string>>;
}

// Isolated child-process backend for Dev and integration tests (never production).
export class ProcessServiceController implements ServiceControllerPort {
  readonly backend: OsBackend = 'process';
  private readonly rootDir: string;
  private readonly port: number;
  private readonly host: string;
  private readonly nodeBinary: string;
  private readonly extraEnv: Readonly<Record<string, string>>;
  private child?: ChildProcess;
  private currentPid?: number;

  constructor(options: ProcessControllerOptions) {
    assertSupportedBackend('process', process.platform, 'dev');
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)
      throw new Error('invalid-port');
    this.rootDir = options.rootDir;
    this.port = options.port;
    this.host = options.host ?? '127.0.0.1';
    this.nodeBinary = options.nodeBinary ?? process.execPath;
    this.extraEnv = options.extraEnv ?? {};
  }

  async isRunning(): Promise<boolean> {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) return true;
    return this.currentPid !== undefined && isPidAlive(this.currentPid);
  }

  async stopAndFence(
    timeoutMs: number,
  ): Promise<{ readonly fenced: boolean; readonly previousPid?: number }> {
    const pid = this.child?.pid ?? this.currentPid;
    if (!pid || !isPidAlive(pid)) {
      this.child = undefined;
      this.currentPid = undefined;
      return { fenced: true, previousPid: pid };
    }
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Process may have exited concurrently.
    }
    const deadline = Date.now() + Math.max(200, timeoutMs);
    while (Date.now() < deadline && isPidAlive(pid)) {
      await delay(25);
    }
    if (isPidAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ignore if exited right before SIGKILL.
      }
      const killDeadline = Date.now() + 1000;
      while (Date.now() < killDeadline && isPidAlive(pid)) {
        await delay(25);
      }
    }
    const fenced = !isPidAlive(pid);
    if (fenced) {
      this.child = undefined;
      this.currentPid = undefined;
    }
    return { fenced, previousPid: pid };
  }

  async start(release: StagedRelease): Promise<{ readonly pid?: number }> {
    if (await this.isRunning()) throw new Error('previous-owner-still-running');
    const active = await readActivePointer(this.rootDir);
    if (!active || active.releaseId !== release.releaseId)
      throw new Error('active-pointer-mismatch');
    const entryPath = join(this.rootDir, 'current', release.entrypoint);
    const child = spawn(this.nodeBinary, [entryPath], {
      cwd: join(this.rootDir, 'current'),
      env: {
        PATH: process.env.PATH ?? '',
        ...this.extraEnv,
        PORT: String(this.port),
        HAUS_BIND_ADDRESS: this.host,
        HAUS_VERSION: release.version,
        HAUS_BUILD_ID: release.buildId,
        HAUS_RELEASE_ID: release.releaseId,
        HAUS_ENTRYPOINT_SHA256: release.entrypointSha256,
      },
      stdio: 'ignore',
    });
    this.child = child;
    this.currentPid = child.pid;
    child.once('exit', () => {
      if (this.child === child) this.child = undefined;
    });
    return { pid: child.pid };
  }

  async probeHealth(release: StagedRelease, timeoutMs: number): Promise<RunningHealthProbe> {
    if (!(await this.isRunning())) return { ok: false, error: 'process-not-running' };
    const probe = await probeHttpHealth(
      `http://${this.host}:${this.port}/health`,
      timeoutMs,
      release,
    );
    if (!probe.ok) return probe;
    if (this.currentPid && probe.pid !== undefined && probe.pid !== this.currentPid)
      return { ...probe, ok: false, error: 'unexpected-process-pid' };
    if (probe.entrypointSha256 && probe.entrypointSha256 !== release.entrypointSha256)
      return { ...probe, ok: false, error: 'entrypoint-digest-mismatch' };
    return probe;
  }
}

export interface SystemdControllerOptions {
  readonly unitName?: string;
  readonly unitFilePath: string;
  readonly healthUrl: string;
  readonly platform?: NodeJS.Platform;
  readonly runSystemctl?: (args: readonly string[]) => Promise<{ stdout: string; stderr: string }>;
}

const SAFE_UNIT_RE = /^[a-zA-Z0-9@._-]{1,64}\.service$/;

// Linux systemd service controller bound strictly to a validated haus-hub.service unit.
export class SystemdServiceController implements ServiceControllerPort {
  readonly backend: OsBackend = 'systemd';
  private readonly unitName: string;
  private readonly healthUrl: string;
  private readonly runSystemctl: (
    args: readonly string[],
  ) => Promise<{ stdout: string; stderr: string }>;

  constructor(options: SystemdControllerOptions) {
    assertSupportedBackend('systemd', options.platform ?? process.platform, 'dev');
    const unitName = options.unitName ?? 'haus-hub.service';
    if (!SAFE_UNIT_RE.test(unitName)) throw new Error('invalid-systemd-unit-name');
    parseHubServiceUnit(readFileSync(options.unitFilePath, 'utf8'));
    this.unitName = unitName;
    this.healthUrl = options.healthUrl;
    this.runSystemctl =
      options.runSystemctl ??
      ((args) => execFileAsync('systemctl', [...args], { timeout: 20_000 }));
  }

  async isRunning(): Promise<boolean> {
    try {
      const { stdout } = await this.runSystemctl(['is-active', this.unitName]);
      return stdout.trim() === 'active';
    } catch {
      return false;
    }
  }

  async stopAndFence(
    timeoutMs: number,
  ): Promise<{ readonly fenced: boolean; readonly previousPid?: number }> {
    let previousPid: number | undefined;
    try {
      const { stdout } = await this.runSystemctl([
        'show',
        '-p',
        'MainPID',
        '--value',
        this.unitName,
      ]);
      const parsed = Number(stdout.trim());
      if (Number.isInteger(parsed) && parsed > 0) previousPid = parsed;
    } catch {
      // Unit may already be stopped.
    }
    await this.runSystemctl(['stop', this.unitName]);
    const deadline = Date.now() + Math.max(200, timeoutMs);
    while (Date.now() < deadline && (await this.isRunning())) {
      await delay(50);
    }
    return { fenced: !(await this.isRunning()), previousPid };
  }

  async start(_release: StagedRelease): Promise<{ readonly pid?: number }> {
    if (await this.isRunning()) throw new Error('previous-owner-still-running');
    await this.runSystemctl(['start', this.unitName]);
    try {
      const { stdout } = await this.runSystemctl([
        'show',
        '-p',
        'MainPID',
        '--value',
        this.unitName,
      ]);
      const parsed = Number(stdout.trim());
      return Number.isInteger(parsed) && parsed > 0 ? { pid: parsed } : {};
    } catch {
      return {};
    }
  }

  async probeHealth(release: StagedRelease, timeoutMs: number): Promise<RunningHealthProbe> {
    if (!(await this.isRunning())) return { ok: false, error: 'unit-not-active' };
    return probeHttpHealth(this.healthUrl, timeoutMs, release);
  }
}

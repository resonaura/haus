/* SPDX-License-Identifier: GPL-3.0-only. Copyright © 2026 Andrii Vynohradov. */

import { spawn } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const HA_VERSION = /^\d{4}\.\d+\.\d+(?:(?:b|rc)\d+|\.dev\d+)?$/;
const FIXED_PACKAGES = [
  'PyTurboJPEG',
  'aiodhcpwatcher',
  'aiodiscover',
  'async-upnp-client',
  'bleak-retry-connector',
  'bleak',
  'bluetooth-adapters',
  'bluetooth-auto-recovery',
  'bluetooth-data-tools',
  'cached-ipaddress',
  'dbus-fast',
  'fnv-hash-fast',
  'ha-ffmpeg',
  'habluetooth',
  'hassil',
  'home-assistant-intents',
  'httpx',
  'ifaddr',
  'mutagen',
  'netifaces-plus',
  'paho-mqtt',
  'psutil-home-assistant',
  'pyserial',
  'pyudev',
  'zeroconf',
] as const;

export interface HaRuntimeEnvironment {
  readonly version: string;
  readonly pythonBin: string;
}

export interface HaRuntimeEnvironmentOptions {
  readonly storageDir: string;
  readonly basePythonBin?: string;
  readonly uvBin?: string;
  readonly requirementsScript?: string;
}

export type HaRuntimeInstallPhase =
  'preparing' | 'installing_core' | 'installing_dependencies' | 'validating';

export interface HaRuntimeProcess {
  readonly stdout: string;
  readonly stderr: string;
}

export class HaRuntimeEnvironmentManager {
  readonly storageDir: string;
  readonly runtimesDir: string;
  readonly activeFile: string;
  private readonly basePythonBin: string;
  private readonly uvBin: string;
  private readonly requirementsScript?: string;

  constructor(options: HaRuntimeEnvironmentOptions) {
    this.storageDir = resolve(options.storageDir);
    this.runtimesDir = join(this.storageDir, 'runtimes');
    this.activeFile = join(this.storageDir, 'runtime.json');
    this.basePythonBin =
      options.basePythonBin ?? process.env.HAUS_HA_PYTHON ?? '/opt/ha-venv/bin/python';
    this.uvBin = options.uvBin ?? process.env.HAUS_UV_BIN ?? '/usr/local/bin/uv';
    const requirementsScript =
      options.requirementsScript ?? process.env.HAUS_HA_REQUIREMENTS_SCRIPT;
    this.requirementsScript = requirementsScript ? resolve(requirementsScript) : undefined;
  }

  resolveActivePythonBin(): string {
    const version = this.readActiveVersion();
    if (!version) return this.basePythonBin;
    const pythonBin = this.pythonBinFor(version);
    return existsSync(pythonBin) ? pythonBin : this.basePythonBin;
  }

  async inspectActive(): Promise<HaRuntimeEnvironment> {
    const pythonBin = this.resolveActivePythonBin();
    const version = await this.readPythonVersion(pythonBin);
    return { version, pythonBin };
  }

  async resolvePython(version: string): Promise<string> {
    if (!HA_VERSION.test(version)) throw Error('ha_runtime_version_invalid');
    if (
      existsSync(this.basePythonBin) &&
      (await this.readPythonVersion(this.basePythonBin)) === version
    ) {
      return this.basePythonBin;
    }
    const pythonBin = this.pythonBinFor(version);
    if (existsSync(pythonBin) && (await this.readPythonVersion(pythonBin)) === version) {
      return pythonBin;
    }
    throw Error('ha_runtime_version_missing');
  }

  async prepare(
    version: string,
    onPhase?: (phase: HaRuntimeInstallPhase) => void,
  ): Promise<HaRuntimeEnvironment> {
    if (!HA_VERSION.test(version)) throw Error('ha_runtime_version_invalid');
    if (version === (await this.readPythonVersion(this.resolveActivePythonBin()))) {
      throw Error('ha_runtime_already_installed');
    }
    if (!existsSync(this.basePythonBin)) throw Error('ha_runtime_base_python_missing');
    if (!existsSync(this.uvBin)) throw Error('ha_runtime_installer_missing');
    if (!this.requirementsScript || !existsSync(this.requirementsScript)) {
      throw Error('ha_runtime_requirements_missing');
    }

    onPhase?.('preparing');
    mkdirSync(this.runtimesDir, { recursive: true, mode: 0o700 });
    const targetDir = this.runtimeDirFor(version);
    const targetPython = this.pythonBinFor(version);
    if (existsSync(targetDir)) {
      const activeVersion = this.readActiveVersion();
      if (activeVersion === version) throw Error('ha_runtime_already_active');
      this.removeExactRuntimeDir(targetDir);
    }

    try {
      await this.run(this.uvBin, ['venv', targetDir, '--python', this.basePythonBin]);
      onPhase?.('installing_core');
      await this.run(this.uvBin, [
        'pip',
        'install',
        '--python',
        targetPython,
        `homeassistant==${version}`,
        'uv',
        'voluptuous-serialize',
      ]);

      const constraints = await this.run(targetPython, [
        '-c',
        'import pathlib, homeassistant; print(pathlib.Path(homeassistant.__file__).with_name("package_constraints.txt"))',
      ]);
      onPhase?.('installing_dependencies');
      await this.run(this.uvBin, [
        'pip',
        'install',
        '--python',
        targetPython,
        '--constraint',
        constraints.stdout,
        ...FIXED_PACKAGES,
      ]);
      const requirements = await this.run(targetPython, [
        this.requirementsScript,
        'esphome',
        'hassio',
        'tag',
        'usb',
        'zeroconf',
      ]);
      const packages = requirements.stdout
        .split(/\r?\n/)
        .map((item) => item.trim())
        .filter(Boolean);
      if (packages.length > 0) {
        await this.run(this.uvBin, [
          'pip',
          'install',
          '--python',
          targetPython,
          '--constraint',
          constraints.stdout,
          ...packages,
        ]);
      }

      onPhase?.('validating');
      const installedVersion = await this.readPythonVersion(targetPython);
      if (installedVersion !== version) throw Error('ha_runtime_version_mismatch');
      await this.run(targetPython, [
        '-c',
        'import homeassistant.components.esphome.config_flow, homeassistant.components.hassio.config_flow, homeassistant.components.tag.config_flow, homeassistant.components.usb.config_flow',
      ]);
      this.writeRuntimeManifest(version);
      return { version, pythonBin: targetPython };
    } catch {
      this.removeExactRuntimeDir(targetDir);
      throw Error('ha_runtime_prepare_failed');
    }
  }

  activate(version: string): void {
    if (!HA_VERSION.test(version) || !existsSync(this.pythonBinFor(version))) {
      throw Error('ha_runtime_candidate_missing');
    }
    const temporary = `${this.activeFile}.${randomUUID()}.tmp`;
    mkdirSync(dirname(this.activeFile), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(temporary, `${JSON.stringify({ version })}\n`, { mode: 0o600, flag: 'wx' });
      // Rename is atomic on the data volume, so a Hub crash keeps the old pointer or the new one.
      renameSync(temporary, this.activeFile);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  }

  async restoreActiveVersion(version: string): Promise<void> {
    const pythonBin = await this.resolvePython(version);
    if (pythonBin === this.basePythonBin) this.clearActive();
    else this.activate(version);
  }

  clearActive(version?: string): void {
    if (version && this.readActiveVersion() !== version) return;
    rmSync(this.activeFile, { force: true });
  }

  pruneInactive(keepVersions: readonly string[]): void {
    if (!existsSync(this.runtimesDir)) return;
    const activeVersion = this.readActiveVersion();
    const keep = new Set(activeVersion ? [...keepVersions, activeVersion] : keepVersions);
    for (const entry of readdirSync(this.runtimesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !HA_VERSION.test(entry.name) || keep.has(entry.name)) continue;
      this.removeExactRuntimeDir(join(this.runtimesDir, entry.name));
    }
  }

  pythonBinFor(version: string): string {
    if (!HA_VERSION.test(version)) throw Error('ha_runtime_version_invalid');
    return join(this.runtimeDirFor(version), 'bin', 'python');
  }

  private runtimeDirFor(version: string): string {
    return join(this.runtimesDir, version);
  }

  private readActiveVersion(): string | undefined {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.activeFile, 'utf8'));
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'version' in parsed &&
        typeof parsed.version === 'string' &&
        HA_VERSION.test(parsed.version)
      )
        return parsed.version;
    } catch {
      return undefined;
    }
    return undefined;
  }

  private async readPythonVersion(pythonBin: string): Promise<string> {
    const result = await this.run(pythonBin, [
      '-c',
      'from importlib.metadata import version; print(version("homeassistant"))',
    ]);
    return result.stdout;
  }

  private writeRuntimeManifest(version: string): void {
    const path = join(this.runtimeDirFor(version), 'haus-runtime.json');
    const temporary = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ version })}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  }

  private removeExactRuntimeDir(path: string): void {
    const resolved = resolve(path);
    if (dirname(resolved) !== resolve(this.runtimesDir)) throw Error('ha_runtime_path_invalid');
    if (!existsSync(this.runtimesDir)) return;
    if (lstatSync(this.runtimesDir).isSymbolicLink()) throw Error('ha_runtime_path_invalid');
    if (!existsSync(resolved)) return;
    if (lstatSync(resolved).isSymbolicLink()) throw Error('ha_runtime_path_invalid');
    rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
  }

  private run(command: string, args: readonly string[]): Promise<HaRuntimeProcess> {
    return new Promise((resolveOutput, reject) => {
      const child = spawn(command, [...args], {
        env: {
          ...process.env,
          UV_CACHE_DIR: join(this.storageDir, 'uv-cache'),
          UV_PYTHON_INSTALL_DIR: '/opt/ha-python',
          UV_LINK_MODE: 'copy',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let failed = false;
      const append = (target: string, chunk: Buffer): string => {
        if (target.length >= 128_000) return target;
        return target + chunk.toString('utf8').slice(0, 128_000 - target.length);
      };
      child.stdout.on('data', (chunk: Buffer) => {
        stdout = append(stdout, chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = append(stderr, chunk);
      });
      const timeout = setTimeout(() => {
        failed = true;
        child.kill('SIGKILL');
        reject(Error('ha_runtime_process_timeout'));
      }, 30 * 60_000);
      timeout.unref();
      child.once('error', () => {
        clearTimeout(timeout);
        if (failed) return;
        failed = true;
        reject(Error('ha_runtime_process_failed'));
      });
      child.once('close', (code) => {
        clearTimeout(timeout);
        if (failed) return;
        if (code !== 0) {
          failed = true;
          reject(Error('ha_runtime_process_failed'));
          return;
        }
        resolveOutput({ stdout: stdout.trim(), stderr: stderr.trim() });
      });
    });
  }
}

export function resolveActiveHaPythonBin(options: HaRuntimeEnvironmentOptions): string {
  return new HaRuntimeEnvironmentManager(options).resolveActivePythonBin();
}

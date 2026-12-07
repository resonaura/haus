/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ChildProcess } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { access, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type {
  DetectionEvent,
  DetectionKind,
  KnownPersonProfile,
  VisionCapabilities,
  VisionWorkerOptions,
  VisionWorkerPort,
} from './types.js';
import { DETECTION_KINDS } from './types.js';
import {
  buildVisionWorkerConfig,
  parseCapabilities,
  resolveVisionTiming,
  updateVisionConfigFile,
  writeInitialVisionConfigFile,
} from './vision-config.js';
import { defaultMediaRuntime, MediaRuntime, spawnRawVideoDecoder } from '@haus/media/pipeline';

const FRAME = 320 * 180 * 3;
const VALID_KINDS = new Set<string>(DETECTION_KINDS);

export interface VisionRuntimeSupportOptions {
  binaryPath?: string;
  modelPath?: string;
}

/** True when either the native vision worker executable or legacy ONNX model is available. */
export async function isVisionWorkerAvailable(
  options: VisionRuntimeSupportOptions = {},
): Promise<boolean> {
  const binaryCandidates: Array<string | URL> = [];
  if (options.binaryPath !== undefined) {
    if (options.binaryPath.trim()) binaryCandidates.push(options.binaryPath.trim());
  } else {
    const envBin = process.env.HAUS_VISION_BIN?.trim();
    if (envBin) binaryCandidates.push(envBin);
    binaryCandidates.push(new URL('./bin/haus-vision-worker', import.meta.url));
    binaryCandidates.push(new URL('../bin/haus-vision-worker', import.meta.url));
  }
  for (const candidate of binaryCandidates) {
    const executable = await access(candidate, constants.X_OK)
      .then(() => true)
      .catch(() => false);
    if (executable) return true;
  }
  const modelTarget = options.modelPath ?? new URL('../vision/model.onnx', import.meta.url);
  return access(modelTarget, constants.R_OK)
    .then(() => true)
    .catch(() => false);
}

function asBox4(value: unknown): [number, number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 4) return undefined;
  const nums = value.map((item) => Number(item));
  if (nums.some((n) => !Number.isFinite(n))) return undefined;
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

/** Drop frames while inference is busy. Never queue seconds of obsolete motion analysis. */
export class VisionWorker implements VisionWorkerPort {
  children: ChildProcess[];
  state: string;
  calibrated: boolean;
  lastFrame: number;
  lastResult: number;
  processingMs?: number;
  capabilities?: VisionCapabilities;
  stopped = false;
  timer?: ReturnType<typeof setInterval>;
  stopping?: Promise<PromiseSettledResult<void>[]>;
  private configFilePath?: string;
  private configOptions: VisionWorkerOptions;

  constructor(options: VisionWorkerOptions) {
    const {
      source,
      mode = 'objects',
      headers,
      onDetection = () => {},
      spawnProcess,
      runtime = defaultMediaRuntime,
      interval,
      binaryPath = process.env.HAUS_VISION_BIN,
      pythonPath = process.env.HAUS_VISION_PYTHON || '/opt/vision-env/bin/python3',
      scriptPath,
      performanceProfile = 'balanced',
      threads,
    } = options;
    if (!['objects', 'motion'].includes(mode)) throw new Error('invalid_detection_mode');
    this.configOptions = options;
    this.children = [];
    this.state = 'starting';
    this.calibrated = false;
    this.lastFrame = this.lastResult = Date.now();

    const timing = resolveVisionTiming(performanceProfile, interval, threads);
    const workerSpawn = spawnProcess ?? runtime.spawnProcess;

    const builtDistBin = fileURLToPath(new URL('./bin/haus-vision-worker', import.meta.url));
    const legacyDistBin = fileURLToPath(new URL('../bin/haus-vision-worker', import.meta.url));
    const effectiveBinary =
      binaryPath ||
      (existsSync(builtDistBin)
        ? builtDistBin
        : existsSync(legacyDistBin)
          ? legacyDistBin
          : undefined);

    let visionProcess: ChildProcess;
    if (effectiveBinary) {
      const cfgPayload = buildVisionWorkerConfig(options);
      this.configFilePath = writeInitialVisionConfigFile(cfgPayload);
      visionProcess = workerSpawn(effectiveBinary, [mode, '--config', this.configFilePath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } else {
      const pythonScript =
        scriptPath || fileURLToPath(new URL('../vision/motion.py', import.meta.url));
      visionProcess = workerSpawn(pythonPath, [pythonScript, mode], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          OPENBLAS_NUM_THREADS: '1',
          OMP_NUM_THREADS: '1',
        },
      });
    }
    this.children.push(visionProcess);

    let line = '',
      ready = false,
      busy = false,
      due = 0,
      capturedAt = 0;

    visionProcess.stdout?.on('data', (chunk: Buffer | string) => {
      line = (line + String(chunk)).slice(-65536);
      const lines = line.split('\n');
      line = lines.pop() || '';
      for (const value of lines) {
        try {
          const item = JSON.parse(value) as {
            type?: string;
            frameIndex?: number;
            frameWidth?: number;
            frameHeight?: number;
            calibrated?: boolean;
            processingMs?: number;
            capabilities?: unknown;
            detections?: Array<Record<string, unknown>>;
          };
          if (item.type === 'ready') {
            ready = true;
            this.capabilities = parseCapabilities(item.capabilities);
          }
          if (item.type === 'frame') {
            busy = false;
            this.lastResult = Date.now();
            this.state = 'running';
            this.calibrated = item.calibrated === true;
            this.processingMs = item.processingMs;
            if (!this.calibrated) continue;
            const frameIndex =
              typeof item.frameIndex === 'number' && Number.isInteger(item.frameIndex)
                ? item.frameIndex
                : undefined;
            const frameWidth =
              typeof item.frameWidth === 'number' && Number.isInteger(item.frameWidth)
                ? item.frameWidth
                : 320;
            const frameHeight =
              typeof item.frameHeight === 'number' && Number.isInteger(item.frameHeight)
                ? item.frameHeight
                : 180;
            for (const detection of (item.detections || []).slice(0, 8)) {
              const rawKind = typeof detection.kind === 'string' ? detection.kind : '';
              if (!VALID_KINDS.has(rawKind)) continue;
              const event: DetectionEvent = {
                kind: rawKind as DetectionKind,
                ...(typeof detection.label === 'string' ? { label: detection.label } : {}),
                ...(typeof detection.confidence === 'number' &&
                Number.isFinite(detection.confidence)
                  ? { confidence: detection.confidence }
                  : {}),
                ...(asBox4(detection.box) ? { box: asBox4(detection.box) } : {}),
                ...(asBox4(detection.normalizedBox)
                  ? { normalizedBox: asBox4(detection.normalizedBox) }
                  : {}),
                ...(typeof detection.trackId === 'number' && Number.isInteger(detection.trackId)
                  ? { trackId: detection.trackId }
                  : {}),
                ...(typeof detection.frameIndex === 'number' &&
                Number.isInteger(detection.frameIndex)
                  ? { frameIndex: detection.frameIndex }
                  : frameIndex !== undefined
                    ? { frameIndex }
                    : {}),
                frameWidth,
                frameHeight,
                ...(typeof detection.personId === 'string' && detection.personId
                  ? { personId: detection.personId }
                  : {}),
                ...(typeof detection.personName === 'string' && detection.personName
                  ? { personName: detection.personName }
                  : {}),
                ...(typeof detection.personScore === 'number' &&
                Number.isFinite(detection.personScore)
                  ? { personScore: detection.personScore }
                  : {}),
                ...(typeof detection.stationaryFrames === 'number' &&
                Number.isInteger(detection.stationaryFrames)
                  ? { stationaryFrames: detection.stationaryFrames }
                  : {}),
                at: capturedAt,
              };
              onDetection(event);
            }
          }
        } catch {
          /* An invalid diagnostic line cannot create a detection. */
        }
      }
    });

    visionProcess.stdin?.on('error', () => this.fail());

    const decoderRuntime = spawnProcess
      ? new MediaRuntime({ tools: runtime.tools, spawnProcess })
      : runtime;
    const decoder = spawnRawVideoDecoder({
      source,
      headers,
      width: 320,
      height: 180,
      fps: timing.fps,
      runtime: decoderRuntime,
    });
    this.children.push(decoder);

    let pending = Buffer.alloc(FRAME),
      offset = 0;

    decoder.stdout?.on('data', (chunk: Buffer) => {
      let start = 0;
      while (start < chunk.length) {
        const length = Math.min(FRAME - offset, chunk.length - start);
        chunk.copy(pending, offset, start, start + length);
        start += length;
        offset += length;
        if (offset === FRAME) {
          this.lastFrame = Date.now();
          if (ready && !busy && this.lastFrame >= due && !this.stopped) {
            busy = true;
            capturedAt = this.lastFrame;
            due =
              this.lastFrame +
              Math.max(timing.intervalMs, (this.processingMs || 0) * timing.backpressureMultiplier);
            visionProcess.stdin?.write(pending);
            pending = Buffer.alloc(FRAME);
          }
          offset = 0;
        }
      }
    });

    for (const child of this.children) {
      child.stderr?.on('data', () => {});
      child.on('error', () => this.fail());
      child.on('exit', () => {
        if (!this.stopped) this.fail();
      });
    }

    this.timer = setInterval(() => {
      if (Date.now() - this.lastFrame > 25000 || Date.now() - this.lastResult > 30000) this.fail();
    }, 5000);
    this.timer.unref();
  }

  async updateKnownPeople(people: readonly KnownPersonProfile[]): Promise<void> {
    if (this.stopped || !this.configFilePath) return;
    this.configOptions = { ...this.configOptions, knownPeople: people };
    await updateVisionConfigFile(
      this.configFilePath,
      buildVisionWorkerConfig(this.configOptions),
    ).catch(() => {});
  }

  fail() {
    if (!this.stopped) {
      this.state = 'failed';
      void this.stop();
    }
  }

  async stop(): Promise<PromiseSettledResult<void>[]> {
    if (this.stopped) return this.stopping ?? Promise.allSettled([]);
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    const configPath = this.configFilePath;
    this.configFilePath = undefined;
    this.stopping = Promise.allSettled(
      this.children.map(
        (child) =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) return resolve();
            const timer = setTimeout(() => child.kill('SIGKILL'), 1500);
            timer.unref();
            child.once('close', () => {
              clearTimeout(timer);
              resolve();
            });
            child.kill('SIGTERM');
          }),
      ),
    ).finally(async () => {
      if (configPath) await unlink(configPath).catch(() => {});
    });
    return this.stopping;
  }
}

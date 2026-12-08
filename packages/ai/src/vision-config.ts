/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DetectionKind,
  DetectionMode,
  ExtractedEmbeddingResult,
  KnownPersonProfile,
  PerformanceProfile,
  VisionCapabilities,
  VisionWorkerOptions,
} from './types.js';
import { DEFAULT_OBJECT_TARGETS, DETECTION_KINDS } from './types.js';

export interface VisionTimingProfile {
  readonly fps: number;
  readonly intervalMs: number;
  readonly backpressureMultiplier: number;
  readonly threads: number;
}

/** Raspberry Pi friendly timing & thread budgets. Never starve capture/recording. */
export function resolveVisionTiming(
  profile: PerformanceProfile = 'balanced',
  overrideInterval?: number,
  overrideThreads?: number,
): VisionTimingProfile {
  const cpus = Math.max(1, availableParallelism());
  const defaultThreads = profile === 'eco' ? 1 : cpus > 4 && profile === 'accurate' ? 2 : 1;
  const threads =
    typeof overrideThreads === 'number' && Number.isInteger(overrideThreads)
      ? Math.max(1, Math.min(4, overrideThreads))
      : defaultThreads;

  if (profile === 'eco') {
    return {
      fps: 1,
      intervalMs: overrideInterval ?? 2500,
      backpressureMultiplier: 5,
      threads,
    };
  }
  if (profile === 'accurate') {
    return {
      fps: 2,
      intervalMs: overrideInterval ?? 800,
      backpressureMultiplier: 3,
      threads,
    };
  }
  return {
    fps: 1,
    intervalMs: overrideInterval ?? 1500,
    backpressureMultiplier: 4,
    threads,
  };
}

export function resolveVisionBinary(binaryPath?: string): string | undefined {
  const candidate = binaryPath?.trim() || process.env.HAUS_VISION_BIN?.trim();
  if (candidate) return candidate;
  const builtDist = fileURLToPath(new URL('./bin/haus-vision-worker', import.meta.url));
  if (existsSync(builtDist)) return builtDist;
  const legacyDist = fileURLToPath(new URL('../bin/haus-vision-worker', import.meta.url));
  if (existsSync(legacyDist)) return legacyDist;
  return undefined;
}

export function resolveModelAssetPaths(
  options: {
    modelPath?: string;
    faceDetectModelPath?: string;
    faceRecModelPath?: string;
    ortLibPath?: string;
  } = {},
): {
  objectModelPath?: string;
  faceDetectModelPath?: string;
  faceRecModelPath?: string;
  ortLibPath?: string;
} {
  const envDir = process.env.HAUS_VISION_MODELS_DIR?.trim();
  const pkgVisionDir = fileURLToPath(new URL('../vision', import.meta.url));
  const candidateDirs = [envDir, pkgVisionDir, '/data/vision-models'].filter((dir): dir is string =>
    Boolean(dir),
  );

  const pickFile = (explicit?: string, envKey?: string, filename?: string): string | undefined => {
    const direct = explicit?.trim() || (envKey ? process.env[envKey]?.trim() : undefined);
    if (direct && existsSync(direct)) return direct;
    if (filename) {
      for (const dir of candidateDirs) {
        const candidate = join(dir, filename);
        if (existsSync(candidate)) return candidate;
      }
    }
    return undefined;
  };

  return {
    objectModelPath: pickFile(options.modelPath, 'HAUS_VISION_MODEL', 'model.onnx'),
    faceDetectModelPath: pickFile(
      options.faceDetectModelPath,
      'HAUS_VISION_FACE_DETECT_MODEL',
      'face-detect.onnx',
    ),
    faceRecModelPath: pickFile(
      options.faceRecModelPath,
      'HAUS_VISION_FACE_REC_MODEL',
      'face-rec.onnx',
    ),
    ortLibPath: options.ortLibPath?.trim() || process.env.HAUS_ORT_LIB?.trim() || undefined,
  };
}

export function normalizeDetectionTargets(
  mode: DetectionMode,
  targets?: readonly string[],
): DetectionKind[] {
  if (!targets || targets.length === 0) {
    return mode === 'motion' ? ['motion'] : [...DEFAULT_OBJECT_TARGETS];
  }
  const allowed = new Set<string>(DETECTION_KINDS);
  const resolved: DetectionKind[] = [];
  for (const raw of targets) {
    const mapped = raw === 'animal' ? 'pet' : raw;
    if (allowed.has(mapped) && !resolved.includes(mapped as DetectionKind)) {
      resolved.push(mapped as DetectionKind);
    }
  }
  return resolved.length > 0
    ? resolved
    : mode === 'motion'
      ? ['motion']
      : [...DEFAULT_OBJECT_TARGETS];
}

export function buildVisionWorkerConfig(
  options: Pick<
    VisionWorkerOptions,
    | 'mode'
    | 'targets'
    | 'recognizePeople'
    | 'knownPeople'
    | 'performanceProfile'
    | 'minConfidence'
    | 'threads'
    | 'modelPath'
    | 'faceDetectModelPath'
    | 'faceRecModelPath'
    | 'ortLibPath'
  >,
): Record<string, unknown> {
  const mode: DetectionMode = options.mode === 'motion' ? 'motion' : 'objects';
  const timing = resolveVisionTiming(options.performanceProfile, undefined, options.threads);
  const assets = resolveModelAssetPaths(options);
  return {
    mode,
    targets: normalizeDetectionTargets(mode, options.targets),
    recognizePeople: options.recognizePeople !== false,
    enablePackageHeuristic: true,
    threads: timing.threads,
    maxDetections: 8,
    minConfidence:
      typeof options.minConfidence === 'number' && Number.isFinite(options.minConfidence)
        ? Math.max(0.15, Math.min(0.95, options.minConfidence))
        : 0.38,
    ...(assets.objectModelPath ? { objectModelPath: assets.objectModelPath } : {}),
    ...(assets.faceDetectModelPath ? { faceDetectModelPath: assets.faceDetectModelPath } : {}),
    ...(assets.faceRecModelPath ? { faceRecModelPath: assets.faceRecModelPath } : {}),
    ...(assets.ortLibPath ? { ortLibPath: assets.ortLibPath } : {}),
    knownPeople: (options.knownPeople ?? []).slice(0, 128).map((person) => ({
      id: person.id,
      name: person.name,
      samples: person.samples.slice(0, 16).map((s) => ({
        model: s.model,
        embedding: s.embedding,
      })),
    })),
  };
}

export function writeInitialVisionConfigFile(payload: Record<string, unknown>): string {
  const filePath = join(tmpdir(), `haus-vision-${randomUUID()}.json`);
  writeFileSync(filePath, JSON.stringify(payload), { mode: 0o600 });
  return filePath;
}

export async function updateVisionConfigFile(
  filePath: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const nextPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(nextPath, JSON.stringify(payload), { mode: 0o600 });
  try {
    await rename(nextPath, filePath);
  } catch (error) {
    await unlink(nextPath).catch(() => {});
    throw error;
  }
}

export function parseCapabilities(raw: unknown): VisionCapabilities | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.ortAvailable !== 'boolean') return undefined;
  return {
    ortAvailable: obj.ortAvailable,
    objectModelLoaded: obj.objectModelLoaded === true,
    faceDetectLoaded: obj.faceDetectLoaded === true,
    faceRecLoaded: obj.faceRecLoaded === true,
    objectBackend: typeof obj.objectBackend === 'string' ? obj.objectBackend : 'heuristic',
    personBackend: typeof obj.personBackend === 'string' ? obj.personBackend : 'appearance',
  };
}

/** Extracts a person embedding from a single BGR24 frame using the native C++ vision worker. */
export async function extractPersonEmbedding(options: {
  bgrFrame: Buffer;
  width?: number;
  height?: number;
  box?: [number, number, number, number];
  binaryPath?: string;
  modelPath?: string;
  faceDetectModelPath?: string;
  faceRecModelPath?: string;
  ortLibPath?: string;
  spawnProcess?: typeof spawn;
}): Promise<ExtractedEmbeddingResult> {
  const width = options.width ?? 320;
  const height = options.height ?? 180;
  if (options.bgrFrame.length !== width * height * 3) {
    throw new Error('invalid_vision_frame_size');
  }
  const binary = resolveVisionBinary(options.binaryPath);
  if (!binary) throw new Error('vision_binary_unavailable');

  const cfgPath = writeInitialVisionConfigFile(
    buildVisionWorkerConfig({
      mode: 'objects',
      recognizePeople: true,
      modelPath: options.modelPath,
      faceDetectModelPath: options.faceDetectModelPath,
      faceRecModelPath: options.faceRecModelPath,
      ortLibPath: options.ortLibPath,
    }),
  );

  const args = [
    '--extract-embedding',
    '--config',
    cfgPath,
    '--width',
    String(width),
    '--height',
    String(height),
  ];
  if (options.box) {
    const [x1, y1, x2, y2] = options.box.map((n) => Math.round(n));
    args.push('--box', `${x1},${y1},${x2},${y2}`);
  }

  try {
    const spawner = options.spawnProcess ?? spawn;
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawner(binary, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('vision_embedding_timeout'));
      }, 15_000);
      timer.unref();
      child.stdout?.on('data', (chunk: Buffer | string) => {
        out += String(chunk);
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error('vision_embedding_failed'));
        else resolve(out.trim());
      });
      child.stdin?.end(options.bgrFrame);
    });
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    if (
      typeof parsed.model !== 'string' ||
      !Array.isArray(parsed.embedding) ||
      parsed.embedding.length === 0
    ) {
      throw new Error('invalid_vision_embedding');
    }
    return {
      model: parsed.model,
      dimensions: parsed.embedding.length,
      faceDetected: parsed.faceDetected === true,
      ...(Array.isArray(parsed.faceBox) && parsed.faceBox.length === 4
        ? { faceBox: parsed.faceBox as [number, number, number, number] }
        : {}),
      embedding: parsed.embedding.map((n) => Number(n)),
    };
  } finally {
    await unlink(cfgPath).catch(() => {});
  }
}

/** Probes the local native vision worker's ONNX & model capabilities without starting a stream. */
export async function probeVisionCapabilities(
  options: {
    binaryPath?: string;
    modelPath?: string;
    faceDetectModelPath?: string;
    faceRecModelPath?: string;
    ortLibPath?: string;
  } = {},
): Promise<VisionCapabilities> {
  const binary = resolveVisionBinary(options.binaryPath);
  const assets = resolveModelAssetPaths(options);
  if (!binary) {
    return {
      ortAvailable: false,
      objectModelLoaded: false,
      faceDetectLoaded: false,
      faceRecLoaded: false,
      objectBackend: 'unavailable',
      personBackend: 'off',
    };
  }
  const cfgPath = writeInitialVisionConfigFile(
    buildVisionWorkerConfig({
      mode: 'objects',
      recognizePeople: true,
      ...assets,
    }),
  );
  try {
    const line = await new Promise<string>((resolve, reject) => {
      const child = spawn(binary, ['objects', '--config', cfgPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let buf = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('vision_probe_timeout'));
      }, 5_000);
      timer.unref();
      child.stdout?.on('data', (chunk: Buffer | string) => {
        buf += String(chunk);
        const idx = buf.indexOf('\n');
        if (idx >= 0) {
          clearTimeout(timer);
          child.stdin?.end();
          child.kill('SIGTERM');
          resolve(buf.slice(0, idx));
        }
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', () => {
        clearTimeout(timer);
        resolve(buf.split('\n')[0] ?? '');
      });
      child.stdin?.end();
    });
    const parsed = JSON.parse(line) as { capabilities?: unknown };
    return (
      parseCapabilities(parsed.capabilities) ?? {
        ortAvailable: false,
        objectModelLoaded: false,
        faceDetectLoaded: false,
        faceRecLoaded: false,
        objectBackend: 'heuristic',
        personBackend: 'appearance',
      }
    );
  } catch {
    return {
      ortAvailable: false,
      objectModelLoaded: false,
      faceDetectLoaded: false,
      faceRecLoaded: false,
      objectBackend: 'heuristic',
      personBackend: 'appearance',
    };
  } finally {
    await unlink(cfgPath).catch(() => {});
  }
}

export type { KnownPersonProfile };

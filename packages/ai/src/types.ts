/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { spawn } from 'node:child_process';
import type { MediaRuntime } from '@haus/media/pipeline';

export type DetectionKind = 'person' | 'pet' | 'vehicle' | 'package' | 'object' | 'motion';

export type DetectionMode = 'objects' | 'motion';

export type PerformanceProfile = 'eco' | 'balanced' | 'accurate';

export const DETECTION_KINDS: readonly DetectionKind[] = [
  'person',
  'pet',
  'vehicle',
  'package',
  'object',
  'motion',
];

export const DEFAULT_OBJECT_TARGETS: readonly DetectionKind[] = [
  'person',
  'pet',
  'vehicle',
  'package',
];

export interface KnownPersonSampleInput {
  model: string;
  embedding: number[];
}

export interface KnownPersonProfile {
  id: string;
  name: string;
  samples: KnownPersonSampleInput[];
}

export interface VisionCapabilities {
  ortAvailable: boolean;
  objectModelLoaded: boolean;
  faceDetectLoaded: boolean;
  faceRecLoaded: boolean;
  objectBackend: string;
  personBackend: string;
}

export interface DetectionEvent {
  kind: DetectionKind;
  label?: string;
  confidence?: number;
  box?: [number, number, number, number];
  normalizedBox?: [number, number, number, number];
  trackId?: number;
  frameIndex?: number;
  frameWidth?: number;
  frameHeight?: number;
  personId?: string;
  personName?: string;
  personScore?: number;
  stationaryFrames?: number;
  at?: number;
  sequence?: number;
}

export interface ExtractedEmbeddingResult {
  model: string;
  dimensions: number;
  faceDetected: boolean;
  faceBox?: [number, number, number, number];
  embedding: number[];
}

export interface VisionWorkerPort {
  state: string;
  lastFrame: number;
  lastResult: number;
  calibrated: boolean;
  processingMs?: number;
  capabilities?: VisionCapabilities;
  updateKnownPeople?: (people: readonly KnownPersonProfile[]) => Promise<void> | void;
  stop: () => Promise<PromiseSettledResult<void>[] | void>;
}

export interface DetectorStartOptions {
  targets?: DetectionKind[];
  recognizePeople?: boolean;
  knownPeople?: KnownPersonProfile[];
  performanceProfile?: PerformanceProfile;
  minConfidence?: number;
}

export interface DetectorJob {
  id: string;
  mode: DetectionMode;
  until: number;
  sequence: number;
  events: (DetectionEvent & { sequence: number })[];
  worker?: VisionWorkerPort;
  overloadedAt?: number;
}

export interface HostPressureSample {
  scope: string;
  memoryFull: number | null;
  ioFull: number | null;
}

export interface CapacityStatus {
  cpus: number;
  memoryBytes: number;
  memoryUsedBytes: number;
  memoryCurrentBytes: number;
  cpu: number;
  pressured: boolean;
  analysisPressured: boolean;
  hostPressure?: HostPressureSample;
}

export interface DetectorsCapacityPort {
  pressured: boolean;
  analysisPressured?: boolean;
  playbackBusy?: boolean;
  detectors: number;
  memoryUsed: number;
  memory: number;
}

export interface VisionWorkerOptions {
  source: string;
  mode?: DetectionMode;
  headers?: string;
  onDetection?: (event: DetectionEvent) => void;
  spawnProcess?: typeof spawn;
  runtime?: MediaRuntime;
  interval?: number;
  binaryPath?: string;
  pythonPath?: string;
  scriptPath?: string;
  modelPath?: string;
  faceDetectModelPath?: string;
  faceRecModelPath?: string;
  ortLibPath?: string;
  targets?: DetectionKind[];
  recognizePeople?: boolean;
  knownPeople?: readonly KnownPersonProfile[];
  performanceProfile?: PerformanceProfile;
  minConfidence?: number;
  threads?: number;
}

export type InferenceDeviceType = 'cpu' | 'edgetpu' | 'gpu' | 'npu';

export interface InferenceModelMetadata {
  name: string;
  target: InferenceDeviceType;
  inputShape: [number, number, number, number];
  labels: string[];
  quantized: boolean;
}

export interface InferencePipelineOptions {
  device?: InferenceDeviceType;
  modelPath?: string;
  concurrency?: number;
}

export interface DetectorSessionRef {
  id: string;
  owner?: string;
}

export interface DetectorSessionsManager {
  owned: (id: string, owner?: string) => { id: string } | null | undefined;
  engine: {
    localRtsp: (id: string) => string;
  };
}

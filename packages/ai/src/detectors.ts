/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID, createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isVisionWorkerAvailable, VisionWorker } from './worker.js';
import type {
  DetectionEvent,
  DetectionKind,
  DetectionMode,
  DetectorJob,
  DetectorsCapacityPort,
  DetectorSessionRef,
  DetectorSessionsManager,
  DetectorStartOptions,
  KnownPersonProfile,
  PerformanceProfile,
  VisionWorkerOptions,
  VisionWorkerPort,
} from './types.js';
import { DETECTION_KINDS } from './types.js';

export const sendJson = (res: ServerResponse, status: number, value: unknown) =>
  res
    .writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    .end(JSON.stringify(value));

export async function parseBody(
  req: IncomingMessage,
  max = 262144,
): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > max) throw new Error('body_too_large');
    chunks.push(buf);
  }
  const bytes = Buffer.concat(chunks);
  const digest = req.headers['x-haus-digest'];
  if (digest && createHash('sha256').update(bytes).digest('hex') !== digest)
    throw new Error('digest_mismatch');
  return JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
}

function parseDetectorStartOptions(input: Record<string, unknown>): DetectorStartOptions {
  const options: DetectorStartOptions = {};
  if (Array.isArray(input.targets)) {
    const allowed = new Set<string>(DETECTION_KINDS);
    options.targets = input.targets
      .map((item) => (item === 'animal' ? 'pet' : String(item)))
      .filter((item): item is DetectionKind => allowed.has(item));
  }
  if (typeof input.recognizePeople === 'boolean') {
    options.recognizePeople = input.recognizePeople;
  }
  if (
    input.performanceProfile === 'eco' ||
    input.performanceProfile === 'balanced' ||
    input.performanceProfile === 'accurate'
  ) {
    options.performanceProfile = input.performanceProfile as PerformanceProfile;
  }
  if (
    typeof input.minConfidence === 'number' &&
    Number.isFinite(input.minConfidence) &&
    input.minConfidence >= 0.15 &&
    input.minConfidence <= 0.95
  ) {
    options.minConfidence = input.minConfidence;
  }
  if (Array.isArray(input.knownPeople)) {
    options.knownPeople = input.knownPeople
      .slice(0, 128)
      .flatMap((entry): KnownPersonProfile[] => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
        const rec = entry as Record<string, unknown>;
        if (typeof rec.id !== 'string' || typeof rec.name !== 'string' || !Array.isArray(rec.samples))
          return [];
        const samples = rec.samples
          .slice(0, 16)
          .flatMap((sample) => {
            if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return [];
            const srec = sample as Record<string, unknown>;
            if (typeof srec.model !== 'string' || !Array.isArray(srec.embedding)) return [];
            const embedding = srec.embedding.slice(0, 512).map((n) => Number(n));
            if (embedding.some((n) => !Number.isFinite(n))) return [];
            return [{ model: srec.model, embedding }];
          });
        return [{ id: rec.id, name: rec.name, samples }];
      });
  }
  return options;
}

export interface DetectorsOptions {
  worker?: (options: VisionWorkerOptions) => VisionWorkerPort;
  now?: () => number;
  binaryPath?: string;
  modelPath?: string;
  sessions?: DetectorSessionsManager;
}

export class Detectors {
  origin: string;
  capacity: DetectorsCapacityPort;
  worker: (options: VisionWorkerOptions) => VisionWorkerPort;
  now: () => number;
  binaryPath?: string;
  modelPath?: string;
  sessions?: DetectorSessionsManager;
  jobs = new Map<string, DetectorJob>();
  supported = false;
  stopped = false;
  pruning = false;
  retiring = 0;
  timer?: ReturnType<typeof setInterval>;

  constructor(
    origin: string,
    capacity: DetectorsCapacityPort,
    {
      worker = (options: VisionWorkerOptions) => new VisionWorker(options),
      now = () => Date.now(),
      binaryPath,
      modelPath,
      sessions,
    }: DetectorsOptions = {},
  ) {
    this.origin = origin;
    this.capacity = capacity;
    this.worker = worker;
    this.now = now;
    this.binaryPath = binaryPath;
    this.modelPath = modelPath;
    this.sessions = sessions;
  }

  async initialize() {
    this.supported = await isVisionWorkerAvailable({
      binaryPath: this.binaryPath,
      modelPath: this.modelPath,
    });
    this.timer = setInterval(() => void this.prune(), 5000);
    this.timer.unref();
  }

  status() {
    return {
      supported: this.supported,
      active: this.jobs.size + (this.retiring ?? 0),
      max:
        (this.capacity.analysisPressured ?? this.capacity.pressured) || this.capacity.playbackBusy
          ? 0
          : this.capacity.detectors,
    };
  }

  start(
    source: string,
    mode: DetectionMode = 'objects',
    session?: DetectorSessionRef,
    options: DetectorStartOptions = {},
  ) {
    const status = this.status();
    if (this.stopped || !status.supported || status.active >= status.max)
      throw new Error('detector_busy');
    const trusted = session && this.sessions?.owned(session.id, session.owner);
    const url = new URL(trusted ? this.sessions!.engine.localRtsp(trusted.id) : source);
    if (
      (!trusted &&
        (url.origin !== this.origin ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          !/^\/cluster\/source\/[a-f0-9]{48}\/[A-Za-z0-9_-]+(?:\.(?:m3u8|ts|m4s|mp4|aac|key))?$/.test(
            url.pathname,
          ))) ||
      !['objects', 'motion'].includes(mode)
    )
      throw new Error('invalid_detector_source');
    const id = randomUUID();
    const job: DetectorJob = {
      id,
      mode,
      until: this.now() + 45000,
      sequence: 0,
      events: [],
    };
    this.jobs.set(id, job);
    try {
      job.worker = this.worker({
        source: url.href,
        mode,
        ...(options.targets ? { targets: options.targets } : {}),
        ...(options.recognizePeople !== undefined
          ? { recognizePeople: options.recognizePeople }
          : {}),
        ...(options.knownPeople ? { knownPeople: options.knownPeople } : {}),
        ...(options.performanceProfile
          ? { performanceProfile: options.performanceProfile }
          : {}),
        ...(options.minConfidence !== undefined ? { minConfidence: options.minConfidence } : {}),
        onDetection: (event: DetectionEvent) => {
          if (this.jobs.get(id) !== job) return;
          job.events.push({ ...event, sequence: ++job.sequence });
          job.events = job.events.slice(-64);
        },
      });
    } catch (error) {
      this.jobs.delete(id);
      throw error;
    }
    return { id };
  }

  async updateKnownPeople(people: readonly KnownPersonProfile[]): Promise<void> {
    await Promise.allSettled(
      [...this.jobs.values()].map((job) => job.worker?.updateKnownPeople?.(people)),
    );
  }

  async remove(id: string) {
    const job = this.jobs.get(id);
    if (job) {
      this.jobs.delete(id);
      this.retiring = (this.retiring ?? 0) + 1;
      try {
        if (job.worker) await job.worker.stop();
      } finally {
        this.retiring--;
      }
    }
  }

  async prune() {
    if (this.pruning) return;
    this.pruning = true;
    try {
      for (const job of this.jobs.values()) {
        const pressure = this.capacity.analysisPressured ?? this.capacity.pressured;
        job.overloadedAt = pressure ? (job.overloadedAt ?? this.now()) : undefined;
        if (
          job.until < this.now() ||
          job.worker?.state === 'failed' ||
          this.capacity.memoryUsed / this.capacity.memory > 0.9 ||
          (job.overloadedAt !== undefined && this.now() - job.overloadedAt > 20000)
        )
          await this.remove(job.id);
      }
    } finally {
      this.pruning = false;
    }
  }

  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (req.method === 'POST' && path === '/v1/detectors') {
      const input = await parseBody(req);
      sendJson(
        res,
        201,
        this.start(
          String(input.source ?? ''),
          (input.mode as DetectionMode) || 'objects',
          input.cameraSessionId
            ? {
                id: String(input.cameraSessionId),
                owner: input.owner ? String(input.owner) : undefined,
              }
            : undefined,
          parseDetectorStartOptions(input),
        ),
      );
      return true;
    }
    const match = /^\/v1\/detectors\/([a-f0-9-]{36})$/.exec(path);
    if (!match) return false;
    if (req.method === 'DELETE') {
      await this.remove(match[1]!);
      sendJson(res, 200, { stopped: true });
      return true;
    }
    if (req.method === 'GET') {
      const job = this.jobs.get(match[1]!);
      if (!job) {
        sendJson(res, 404, { error: 'detector_not_found' });
        return true;
      }
      job.until = this.now() + 45000;
      sendJson(res, 200, {
        id: job.id,
        state: job.worker?.state,
        events: job.events,
        lastFrameAt: job.worker?.lastFrame,
        lastResultAt: job.worker?.lastResult,
        processingMs: job.worker?.processingMs,
        calibrated: job.worker?.calibrated,
        capabilities: job.worker?.capabilities,
      });
      return true;
    }
    return false;
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await Promise.allSettled([...this.jobs.keys()].map((id) => this.remove(id)));
  }
}

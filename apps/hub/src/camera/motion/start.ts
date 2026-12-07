/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { KnownPersonProfile } from '@haus/ai';
import { nodeJson } from '@haus/servers';
import { nvrCameraSource } from '../source-url.js';
import type { AutonomousActivity, NodeTarget } from './activity.js';
import { analysisAssignment, analysisPreference, type AnalysisNode } from './placement.js';
import type { MotionDetectionMode } from './settings.js';
import type {
  LocalCapacityMonitor,
  LocalVisionWorkerConstructor,
  MotionCamera,
  MotionCluster,
  MotionConfig,
  MotionDetectionEvent,
  MotionJob,
  MotionWarmPort,
} from './types.js';

/** Registry polls and changing sensor states do not revoke an unchanged acquisition. */
export function motionRevision(cameras: readonly MotionCamera[]): string {
  return JSON.stringify(
    cameras
      .map((camera) => [
        camera.id,
        camera.enabled,
        camera.available,
        camera.motionDetection,
        camera.nativeSource,
        camera.kitsuneSource,
        camera.independentSource,
        camera.playbackSource,
        camera.aliases,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}

export async function eachMotionWorker<T>(
  items: readonly T[],
  visit: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(8, items.length) }, async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        await visit(items[index]!);
      }
    }),
  );
}

export function motionConfigHash(camera: MotionCamera): string {
  const m = camera.motionDetection;
  return JSON.stringify([
    m?.mode,
    m?.targets,
    m?.recognizePeople,
    m?.performanceProfile,
    m?.minConfidence,
  ]);
}

function workerOptionsFor(
  camera: MotionCamera,
  knownPeople: readonly KnownPersonProfile[] | undefined,
): Record<string, unknown> {
  const m = camera.motionDetection;
  const recognize = m?.recognizePeople !== false;
  return {
    ...(m?.targets?.length ? { targets: m.targets } : {}),
    ...(m?.recognizePeople !== undefined ? { recognizePeople: m.recognizePeople } : {}),
    ...(recognize && knownPeople?.length ? { knownPeople } : {}),
    ...(m?.performanceProfile ? { performanceProfile: m.performanceProfile } : {}),
    ...(typeof m?.minConfidence === 'number' ? { minConfidence: m.minConfidence } : {}),
  };
}

export interface MotionStartController {
  stopped: boolean;
  epoch: number;
  abort: AbortController;
  localSupported: boolean;
  localPressured: boolean;
  capacity?: LocalCapacityMonitor;
  worker?: LocalVisionWorkerConstructor;
  ha?: {
    stream(cameraId: string): Promise<string>;
  };
  warm: MotionWarmPort;
  cluster: MotionCluster;
  config: MotionConfig;
  autonomous?: AutonomousActivity;
  jobs: Map<string, MotionJob>;
  cooldowns: Map<string, number>;
  now(): number;
  isCurrent?(camera: MotionCamera): boolean;
  loadKnownPeople?(): Promise<KnownPersonProfile[]>;
  candidates(camera?: MotionCamera): AnalysisNode[];
  release(cameraId: string): Promise<void>;
  deliver(camera: MotionCamera, event: MotionDetectionEvent, expected?: MotionJob): unknown;
}

function currentAcquisition(
  controller: MotionStartController,
  camera: MotionCamera,
  epoch: number,
): boolean {
  return (
    !controller.stopped && (controller.epoch === epoch || controller.isCurrent?.(camera) === true)
  );
}

export async function startMotionCamera(
  controller: MotionStartController,
  camera: MotionCamera,
): Promise<void> {
  if (controller.stopped) return;
  const epoch = controller.epoch;
  const mode = camera.motionDetection?.mode;
  if (mode !== 'objects' && mode !== 'motion') return;
  if (controller.warm.sessions) {
    await startNvrMotionCamera(controller, camera, epoch, mode);
    return;
  }
  const candidates = controller.candidates(camera).slice(0, 3);
  if (
    !candidates.length &&
    (!['auto', 'home'].includes(analysisPreference(camera)) ||
      !controller.localSupported ||
      [...controller.jobs.values()].some((job) => job.local))
  ) {
    return;
  }
  if (!controller.ha) return;
  const sourceDeadline = AbortSignal.any([controller.abort.signal, AbortSignal.timeout(6000)]);
  const source = await Promise.race([
    controller.ha.stream(camera.id),
    once(sourceDeadline, 'abort').then(() => {
      throw new Error('detector_source_timeout');
    }),
  ]);
  if (!currentAcquisition(controller, camera, epoch)) return;
  const knownPeople =
    mode === 'objects' && camera.motionDetection?.recognizePeople !== false
      ? await controller.loadKnownPeople?.().catch(() => [])
      : undefined;
  const extraOpts = workerOptionsFor(camera, knownPeople);
  const configHash = motionConfigHash(camera);
  for (const node of controller.candidates(camera).slice(0, 3)) {
    const entry = { id: camera.id, source, expires: controller.now() + 45000 };
    const lease = randomBytes(24).toString('hex');
    controller.warm.leases.set(lease, entry);
    try {
      const origin = controller.cluster.health.get(node.id)?.remote?.relayOrigin;
      const resource = controller.warm.resource ? controller.warm.resource(entry, source) : '';
      const url = new URL(`/cluster/source/${lease}/${resource}`, origin).href;
      const remote = (await nodeJson(node as NodeTarget, '/v1/detectors', {
        method: 'POST',
        data: { source: url, mode, ...extraOpts },
        timeout: 5000,
        signal: controller.abort.signal,
      })) as { id?: string };
      if (!remote.id || !/^[a-f0-9-]{36}$/.test(remote.id)) {
        throw new Error('invalid_detector_job');
      }
      const job: MotionJob = {
        id: remote.id,
        node,
        lease,
        entry,
        mode,
        configHash,
        state: 'starting',
        sequence: 0,
      };
      controller.jobs.set(camera.id, job);
      if (!currentAcquisition(controller, camera, epoch)) {
        await controller.release(camera.id);
      }
      return;
    } catch {
      controller.warm.leases.delete(lease);
      controller.cooldowns.set(node.id, controller.now() + 30000);
    }
  }
  // Only one bounded local fallback. Production images include the same worker as the NVR.
  if (
    !['auto', 'home'].includes(analysisPreference(camera)) ||
    controller.candidates(camera).length ||
    !controller.localSupported ||
    [...controller.jobs.values()].some((job) => job.local)
  ) {
    return;
  }
  if (
    controller.stopped ||
    !controller.capacity?.detectors ||
    controller.localPressured ||
    !controller.worker
  ) {
    return;
  }
  const job: MotionJob = { local: true, mode, configHash };
  const WorkerCtor = controller.worker;
  const worker = new WorkerCtor({
    source,
    mode,
    headers: `Authorization: Bearer ${controller.config.token ?? ''}\r\n`,
    interval: 2500,
    ...extraOpts,
    onDetection: (event) => controller.deliver(camera, event, job),
  });
  job.worker = worker;
  controller.jobs.set(camera.id, job);
  if (!currentAcquisition(controller, camera, epoch)) {
    await controller.release(camera.id);
  }
}

export async function startNvrMotionCamera(
  controller: MotionStartController,
  camera: MotionCamera,
  epoch: number,
  mode: MotionDetectionMode,
): Promise<void> {
  const sessions = controller.warm.sessions;
  if (!sessions) return;
  const owner = `assist-${randomUUID()}`;
  const prior = controller.autonomous?.priorNode(camera);
  const choices = controller.candidates(camera);
  if (prior && analysisAssignment(camera, { node: prior })) {
    const index = choices.findIndex((node) => node.id === prior.id);
    if (index >= 0) choices.splice(index, 1);
    choices.unshift(prior);
  }
  const knownPeople =
    mode === 'objects' && camera.motionDetection?.recognizePeople !== false
      ? await controller.loadKnownPeople?.().catch(() => [])
      : undefined;
  const extraOpts = workerOptionsFor(camera, knownPeople);
  const configHash = motionConfigHash(camera);
  for (const node of choices.slice(0, 3)) {
    try {
      if (
        controller.autonomous &&
        controller.autonomous.enabled(camera) &&
        controller.cluster.health.get(node.id)?.remote?.features?.autonomousCameraActivity === 1
      ) {
        const status = await controller.autonomous.ensure(camera, node);
        controller.jobs.set(camera.id, {
          autonomous: true,
          node,
          policyId: status.policyId,
          mode,
          configHash,
          state: status.state,
          sequence: 0,
        });
        if (!currentAcquisition(controller, camera, epoch)) {
          await controller.release(camera.id);
        }
        return;
      }
      if (!sessions.ensure) throw new Error('sessions_ensure_required');
      const entry = await sessions.ensure(camera, owner, false, node);
      const remote = (await nodeJson(node as NodeTarget, '/v1/detectors', {
        method: 'POST',
        data: { cameraSessionId: entry.id, owner, mode, ...extraOpts },
        timeout: 5000,
        signal: controller.abort.signal,
      })) as { id?: string };
      if (!remote.id || !/^[a-f0-9-]{36}$/.test(remote.id)) {
        throw new Error('invalid_detector_job');
      }
      controller.jobs.set(camera.id, {
        id: remote.id,
        node,
        sessionId: entry.id,
        sessionOwner: owner,
        mode,
        configHash,
        state: 'starting',
        sequence: 0,
      });
      if (!currentAcquisition(controller, camera, epoch)) {
        await controller.release(camera.id);
      }
      return;
    } catch {
      await sessions.release?.(camera.id, owner);
      controller.cooldowns.set(node.id, controller.now() + 30000);
    }
  }
  if (
    !['auto', 'home'].includes(analysisPreference(camera)) ||
    controller.candidates(camera).length ||
    !controller.localSupported ||
    [...controller.jobs.values()].some((job) => job.local) ||
    !controller.capacity?.detectors ||
    controller.localPressured ||
    controller.stopped ||
    !currentAcquisition(controller, camera, epoch) ||
    !controller.worker
  ) {
    return;
  }
  await controller.autonomous?.prepareLocal(camera.id);
  if (!currentAcquisition(controller, camera, epoch)) return;
  const source = nvrCameraSource(camera, sessions.registry());
  const job: MotionJob = { local: true, mode, configHash };
  const WorkerCtor = controller.worker;
  job.worker = new WorkerCtor({
    source: source.url,
    mode,
    interval: 2500,
    ...extraOpts,
    onDetection: (event) => controller.deliver(camera, event, job),
  });
  controller.jobs.set(camera.id, job);
}

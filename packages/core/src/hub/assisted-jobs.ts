/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Client-Assisted Scoped Jobs Coordinator (§19 / §54).
 * Allows connected Mobile/Desktop apps to perform bounded helper work (discovery, OAuth
 * authorization flows, commissioning assistance, metadata normalization) under explicit
 * single-executor ownership, deadlines, cancellation, idempotency, and Hub-side result
 * validation—without ever making a phone mandatory for autonomous Hub operation.
 */

import type { CapabilityId } from '../capabilities/registry.js';

export type AssistedJobKind =
  'discovery' | 'oauth_flow' | 'commissioning_assist' | 'metadata_normalize' | 'protocol_assist';

export type AssistedJobStatus =
  'pending' | 'claimed' | 'completed' | 'cancelled' | 'expired' | 'rejected';

export interface AssistedJob {
  readonly jobId: string;
  readonly kind: AssistedJobKind;
  readonly capability: CapabilityId;
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly status: AssistedJobStatus;
  readonly executorClientId?: string;
  readonly claimedAtMs?: number;
  readonly result?: unknown;
  readonly rejectionReason?: string;
}

export interface CreateAssistedJobInput {
  readonly jobId: string;
  readonly kind: AssistedJobKind;
  readonly capability: CapabilityId;
  readonly scope: string;
  readonly idempotencyKey: string;
  readonly ttlMs: number;
}

export type JobResultValidator = (
  job: AssistedJob,
  result: unknown,
) => { readonly ok: true } | { readonly ok: false; readonly reason: string };

const MAX_TTL_MS = 15 * 60 * 1000;

export class AssistedJobCoordinator {
  private readonly jobs = new Map<string, AssistedJob>();
  private readonly byIdempotency = new Map<string, string>();

  constructor(private readonly now: () => number = Date.now) {}

  create(input: CreateAssistedJobInput): AssistedJob {
    const existingId = this.byIdempotency.get(input.idempotencyKey);
    if (existingId) {
      const existing = this.jobs.get(existingId);
      if (existing) return existing;
    }
    const createdAtMs = this.now();
    const ttl = Math.max(1_000, Math.min(input.ttlMs, MAX_TTL_MS));
    const job: AssistedJob = {
      jobId: input.jobId,
      kind: input.kind,
      capability: input.capability,
      scope: input.scope,
      idempotencyKey: input.idempotencyKey,
      createdAtMs,
      expiresAtMs: createdAtMs + ttl,
      status: 'pending',
    };
    this.jobs.set(job.jobId, job);
    this.byIdempotency.set(job.idempotencyKey, job.jobId);
    return job;
  }

  claim(
    jobId: string,
    clientId: string,
    authorizedScopes: readonly string[],
  ): AssistedJob | undefined {
    this.pruneExpired();
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'pending') return undefined;
    if (!authorizedScopes.includes(job.scope) && !authorizedScopes.includes('*')) return undefined;
    const claimed: AssistedJob = {
      ...job,
      status: 'claimed',
      executorClientId: clientId,
      claimedAtMs: this.now(),
    };
    this.jobs.set(jobId, claimed);
    return claimed;
  }

  complete(
    jobId: string,
    clientId: string,
    result: unknown,
    validate: JobResultValidator,
  ): AssistedJob {
    this.pruneExpired();
    const job = this.jobs.get(jobId);
    if (!job) throw new Error('job_not_found');
    if (job.status !== 'claimed' || job.executorClientId !== clientId) {
      throw new Error('job_executor_mismatch');
    }
    const verdict = validate(job, result);
    const next: AssistedJob = verdict.ok
      ? { ...job, status: 'completed', result }
      : { ...job, status: 'rejected', rejectionReason: verdict.reason };
    this.jobs.set(jobId, next);
    return next;
  }

  cancel(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job || (job.status !== 'pending' && job.status !== 'claimed')) return false;
    this.jobs.set(jobId, { ...job, status: 'cancelled' });
    return true;
  }

  get(jobId: string): AssistedJob | undefined {
    this.pruneExpired();
    return this.jobs.get(jobId);
  }

  pruneExpired(): number {
    const nowMs = this.now();
    let expired = 0;
    for (const [id, job] of this.jobs) {
      if ((job.status === 'pending' || job.status === 'claimed') && nowMs >= job.expiresAtMs) {
        this.jobs.set(id, { ...job, status: 'expired' });
        expired += 1;
      }
    }
    return expired;
  }
}

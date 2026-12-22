/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSIST_LIMITS,
  AssistCoordinator,
  type AssistClient,
  type AssistJob,
  type AssistOffer,
  type AssistRequest,
} from '../../src/assist/index.js';

const phone: AssistClient = { clientId: 'phone', name: 'Phone', role: 'admin', homeId: 'home' };
const tablet: AssistClient = { ...phone, clientId: 'tablet', name: 'Tablet', role: 'member' };
const offer: AssistOffer = {
  schema: 1,
  surface: 'phone',
  tasks: ['discovery.lan'],
  conditions: { network: 'lan', charging: true, saver: false },
};
const request: AssistRequest<string[]> = {
  task: 'discovery.lan',
  key: 'scan',
  payload: { listenMs: 1_000 },
  timeoutMs: 20_000,
  accept: (output) => (Array.isArray(output) ? output.map(String) : undefined),
  count: (value) => value.length,
};

let now = 0;
let due: Array<{ at: number; run: () => void }> = [];
const announce = vi.fn();
const hub = () =>
  new AssistCoordinator({
    announce,
    now: () => now,
    id: () => `job-${now}-${Math.trunc(Math.random() * 1e9)}`,
    schedule: (run, ms) => {
      const entry = { at: now + ms, run };
      due.push(entry);
      return () => {
        due = due.filter((other) => other !== entry);
      };
    },
  });
function pass(ms: number): void {
  const end = now + ms;
  for (;;) {
    const next = due.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    now = next.at;
    due = due.filter((entry) => entry !== next);
    next.run();
  }
  now = end;
}
function job(value: ReturnType<AssistCoordinator['claim']>): AssistJob {
  if (!value || 'refused' in value) throw new Error(`no job: ${JSON.stringify(value)}`);
  return value;
}

beforeEach(() => {
  now = 1_000;
  due = [];
  announce.mockClear();
});

describe('clients that help a hub', () => {
  it('lets nobody help until an administrator allows it', async () => {
    const assist = hub();
    expect(assist.offer(phone, offer)).toEqual({ refused: 'not_allowed' });
    expect(await assist.request(request)).toMatchObject({ outcome: 'alone', reason: 'nobody' });
    assist.allow(true);
    expect(assist.offer(phone, offer)).toMatchObject({ tasks: ['discovery.lan'], homeId: 'home' });
    for (const role of ['guest', 'node'] as const)
      expect(assist.offer({ ...tablet, role }, offer)).toEqual({ refused: 'not_allowed' });
  });

  it('takes an offer only from a device that is fit for the work', () => {
    const assist = hub();
    assist.allow(true);
    const with_ = (conditions: Partial<AssistOffer['conditions']>, schema = 1) =>
      assist.offer(phone, {
        ...offer,
        schema,
        conditions: { ...offer.conditions, ...conditions },
      });
    expect(with_({ network: 'other' })).toEqual({ refused: 'network_unsuitable' });
    expect(with_({ saver: true })).toEqual({ refused: 'power_low' });
    expect(with_({ charging: false, level: 0.1 })).toEqual({ refused: 'power_low' });
    expect(with_({ charging: true, level: 0.1 })).toHaveProperty('expiresAt');
    expect(with_({}, 2)).toEqual({ refused: 'schema_unsupported' });
    // An offer that is not taken ends the one before it.
    expect(assist.helperViews()).toEqual([]);
  });

  it('gives one piece of work to one helper, and takes what it found', async () => {
    const assist = hub();
    assist.allow(true);
    assist.offer(phone, offer);
    assist.offer(tablet, offer);
    const answer = assist.request(request);
    expect(announce).toHaveBeenCalledOnce();
    // The same work is not started twice.
    expect(assist.request({ ...request })).toBe(answer);

    const mine = job(assist.claim('phone'));
    expect(assist.claim('tablet')).toBeUndefined();
    // Asking again gives the same work, so a lost answer does no harm.
    expect(job(assist.claim('phone'))).toMatchObject({ jobId: mine.jobId, fence: mine.fence });
    expect(assist.complete('tablet', mine.jobId, mine.fence, ['x'])).toEqual({
      refused: 'lease_lost',
    });
    pass(500);
    expect(assist.complete('phone', mine.jobId, mine.fence, ['a', 'b'])).toEqual({ count: 2 });
    expect(await answer).toEqual({ outcome: 'done', value: ['a', 'b'], ms: 500 });
    expect(assist.complete('phone', mine.jobId, mine.fence, ['c'])).toEqual({
      refused: 'job_unknown',
    });
    expect(assist.recent()[0]).toMatchObject({ outcome: 'done', helper: 'Phone', count: 2 });
    expect(assist.helperViews().map(({ name, done }) => [name, done])).toEqual([
      ['Phone', 1],
      ['Tablet', 0],
    ]);
  });

  it('hands the work on when a helper goes silent, and does not take what it sends later', async () => {
    const assist = hub();
    assist.allow(true);
    assist.offer(phone, offer);
    assist.offer(tablet, offer);
    const answer = assist.request(request);
    const first = job(assist.claim('phone'));
    pass(ASSIST_LIMITS.leaseMs + 1);
    // It had its turn.
    expect(assist.claim('phone')).toBeUndefined();
    const second = job(assist.claim('tablet'));
    expect(second.jobId).toBe(first.jobId);
    expect(second.fence).toBeGreaterThan(first.fence);
    expect(assist.complete('phone', first.jobId, first.fence, ['late'])).toEqual({
      refused: 'lease_lost',
    });
    expect(assist.complete('tablet', second.jobId, second.fence, ['found'])).toEqual({ count: 1 });
    expect(await answer).toMatchObject({ outcome: 'done', value: ['found'] });
  });

  it('keeps the work with a helper that says that it goes on, and never past its end', async () => {
    const assist = hub();
    assist.allow(true);
    assist.offer(phone, offer);
    const answer = assist.request({ ...request, timeoutMs: 9_000 });
    const mine = job(assist.claim('phone'));
    pass(3_000);
    expect(job(assist.renew('phone', mine.jobId, mine.fence)).leaseUntil).toBe(8_000);
    pass(3_000);
    expect(job(assist.renew('phone', mine.jobId, mine.fence)).leaseUntil).toBe(10_000);
    pass(3_001);
    expect(await answer).toMatchObject({ outcome: 'alone', reason: 'timeout' });
    expect(assist.renew('phone', mine.jobId, mine.fence)).toEqual({ refused: 'job_unknown' });
  });

  it('goes on alone when nobody takes the work in time', async () => {
    const assist = hub();
    assist.allow(true);
    assist.offer(phone, offer);
    const answer = assist.request(request);
    pass(ASSIST_LIMITS.pickupMs);
    expect(await answer).toEqual({
      outcome: 'alone',
      reason: 'nobody',
      ms: ASSIST_LIMITS.pickupMs,
    });
    expect(assist.claim('phone')).toBeUndefined();
  });

  it('does not trust a helper again that sends back something else', async () => {
    const assist = hub();
    assist.allow(true);
    assist.offer(phone, offer);
    const answer = assist.request(request);
    const mine = job(assist.claim('phone'));
    expect(assist.complete('phone', mine.jobId, mine.fence, { unlock: 'front door' })).toEqual({
      refused: 'output_invalid',
    });
    expect(await answer).toMatchObject({ outcome: 'refused', reason: 'output_invalid' });
    expect(assist.offer(phone, offer)).toEqual({ refused: 'not_allowed' });
    pass(10 * 60_000 + 1);
    expect(assist.offer(phone, offer)).toHaveProperty('expiresAt');

    const second = assist.request(request);
    const large = job(assist.claim('phone'));
    const output = ['x'.repeat(ASSIST_LIMITS.outputBytes)];
    expect(assist.complete('phone', large.jobId, large.fence, output)).toEqual({
      refused: 'output_too_large',
    });
    expect(await second).toMatchObject({ outcome: 'refused' });
  });

  it('lets go of everything when it is switched off or a helper loses its rights', async () => {
    const assist = hub();
    assist.allow(true);
    assist.offer(phone, offer);
    const first = assist.request(request);
    const mine = job(assist.claim('phone'));
    assist.withdraw('phone');
    expect(await first).toMatchObject({ outcome: 'alone', reason: 'released' });
    expect(assist.complete('phone', mine.jobId, mine.fence, ['a'])).toEqual({
      refused: 'job_unknown',
    });
    expect(assist.claim('phone')).toEqual({ refused: 'grant_missing' });

    assist.offer(phone, offer);
    const second = assist.request(request);
    job(assist.claim('phone'));
    assist.allow(false);
    expect(await second).toMatchObject({ outcome: 'alone', reason: 'stopped' });
    expect(assist.helperViews()).toEqual([]);
    expect(due).toEqual([]);
  });

  it('forgets an offer that is not made again', () => {
    const assist = hub();
    assist.allow(true);
    assist.offer(phone, offer);
    pass(ASSIST_LIMITS.offerSeconds * 1_000);
    expect(assist.helperViews()).toEqual([]);
    expect(assist.claim('phone')).toEqual({ refused: 'grant_missing' });
  });
});

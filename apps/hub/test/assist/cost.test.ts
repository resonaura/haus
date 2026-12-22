/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * What a search costs the hub with a helper and without one, for homes of 8, 16 and 24 devices.
 * Not a test of a limit: `HAUS_MEASURE=1 npx vitest run apps/hub/test/assist/cost.test.ts` prints
 * a table. The hub and the helper run in one process here, so the numbers of the helper count
 * against the hub and are an upper bound.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { AssistJob } from '@haus/core/assist';
import type { DiscoveredCandidate } from '@haus/core';
import { afterAll, beforeAll, describe, it } from 'vitest';
import type { HubAuthService } from '../../src/auth/service.js';
import { HUB_AUTH_SERVICE } from '../../src/auth/tokens.js';
import { LanDiscoveryService } from '../../src/commissioning/lan/scanner.js';
import { createNestApp } from '../../src/nest.js';
import { announcement } from './support/announcement.js';

const LISTEN_MS = 500;

describe.runIf(process.env.HAUS_MEASURE)('the cost of a search', () => {
  let directory: string;
  let app: INestApplication;
  let origin: string;
  let sent = 0;
  let received = 0;
  const rows: string[] = [];

  const call = async (token: string, path: string, method: string, body?: unknown) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(text ? { 'content-type': 'application/json' } : {}),
      },
      ...(text ? { body: text } : {}),
    });
    const answer = await response.text();
    received += text?.length ?? 0;
    sent += answer.length;
    return JSON.parse(answer) as Record<string, unknown>;
  };
  const search = async () => {
    const found = await call('admin', '/api/commissioning/discoveries/scan', 'POST', {
      timeoutMs: LISTEN_MS,
    });
    return found.discoveries as readonly DiscoveredCandidate[];
  };
  const measure = async (name: string, devices: number, work: () => Promise<number>) => {
    const samples: { cpu: number; ms: number; heap: number }[] = [];
    let found = 0;
    for (let round = 0; round < 12; round++) {
      globalThis.gc?.();
      const heap = process.memoryUsage().heapUsed;
      const cpu = process.cpuUsage();
      const start = performance.now();
      [sent, received] = [0, 0];
      found = await work();
      const used = process.cpuUsage(cpu);
      samples.push({
        cpu: (used.user + used.system) / 1_000,
        ms: performance.now() - start,
        heap: process.memoryUsage().heapUsed - heap,
      });
    }
    // The first rounds are warm-up.
    const warm = samples.slice(4);
    const middle = (pick: (sample: (typeof warm)[number]) => number) =>
      warm.map(pick).sort((a, b) => a - b)[Math.floor(warm.length / 2)] ?? 0;
    rows.push(
      [
        name.padEnd(34),
        String(devices).padStart(7),
        String(found).padStart(5),
        `${middle(({ ms }) => ms).toFixed(0)} ms`.padStart(9),
        `${middle(({ cpu }) => cpu).toFixed(1)} ms`.padStart(9),
        `${(middle(({ heap }) => heap) / 1024).toFixed(0)} KiB`.padStart(10),
        `${((sent + received) / 1024).toFixed(1)} KiB`.padStart(9),
      ].join(' '),
    );
  };

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'haus-assist-cost-'));
    app = await createNestApp({
      dataDirectory: directory,
      env: { ...process.env, HAUS_MQTT_PORT: '0' },
    });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    const auth = app.get<HubAuthService>(HUB_AUTH_SERVICE);
    auth.registerToken('admin', { clientId: 'desk' });
    auth.registerToken('phone', { clientId: 'phone', clientName: 'Phone' });
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    rmSync(directory, { recursive: true, force: true });
    process.stdout.write(
      `\n${'search'.padEnd(34)} devices found   latency       cpu       heap   traffic\n${rows.join('\n')}\n`,
    );
  }, 60_000);

  it('measures', async () => {
    const own = app.get(LanDiscoveryService);
    for (const devices of [8, 16, 24]) {
      const address = (index: number) => `192.168.${devices}.${index + 10}`;
      const all = Array.from({ length: devices }, (_, index) => index);
      const mine = (found: readonly DiscoveredCandidate[]) =>
        found.filter(({ addresses }) => addresses[0]?.startsWith(`192.168.${devices}.`)).length;

      await call('admin', '/api/assist', 'PATCH', { allowed: false });
      await measure('alone, devices out of hearing', devices, async () => mine(await search()));

      await call('admin', '/api/assist', 'PATCH', { allowed: true });
      const offer = {
        schema: 1,
        surface: 'phone',
        tasks: ['discovery.lan'],
        conditions: { network: 'lan', charging: true, saver: false },
      };
      await measure('with a helper that hears them', devices, async () => {
        await call('phone', '/api/assist/offer', 'POST', offer);
        const searching = search();
        let job: AssistJob | undefined;
        while (!job)
          job = (await call('phone', '/api/assist/jobs/claim', 'POST')).job as
            AssistJob | undefined;
        await new Promise((resolve) => setTimeout(resolve, LISTEN_MS));
        await call('phone', `/api/assist/jobs/${job.jobId}/output`, 'POST', {
          fence: job.fence,
          output: {
            covered: ['_hue._tcp'],
            sightings: all.map((index) => ({
              serviceType: '_hue._tcp',
              name: `Bridge ${devices}-${index}`,
              addresses: [address(index)],
              port: 443,
              text: {},
            })),
          },
        });
        return mine(await searching);
      });

      await call('admin', '/api/assist', 'PATCH', { allowed: false });
      await measure('alone, devices within hearing', devices, async () => {
        const searching = search();
        for (const index of all)
          own.handleMdnsDatagram(
            announcement(address(index), `Bridge ${devices}-${index}`),
            address(index),
          );
        return mine(await searching);
      });
    }
  }, 240_000);
});

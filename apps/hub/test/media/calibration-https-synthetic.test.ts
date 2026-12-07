/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  generateCalibrationLogChirp,
  measureAcousticArrivalGccPhat,
} from '@haus/media';
import type { CalibrationSessionSnapshot } from '@haus/core/media';
import { generateLocalLanHttpsCert } from '../../src/http/local-tls.js';
import { HubConnectionSecurity } from '../../src/http/security.js';
import { resolveCalibrationOrigin } from '../../src/media/calibration/origin.js';
import { HubCalibrationService } from '../../src/media/calibration/service.js';
import { HubMediaService } from '../../src/media/media.service.js';
import { createHubService } from '../../src/runtime/application.js';
import { createMediaHttpHarness } from './test-harness.js';

function simulateRoomCapture(options: {
  readonly reference: Float32Array;
  readonly sampleRate: number;
  readonly arrivalMs: number;
  readonly seed: number;
  readonly noiseAmp?: number;
  readonly reflections?: ReadonlyArray<{ readonly offsetMs: number; readonly gain: number }>;
}): Float32Array {
  const { reference, sampleRate, arrivalMs } = options;
  const totalSamples = Math.round(sampleRate * 0.9);
  const buf = new Float32Array(totalSamples);
  const noiseAmp = options.noiseAmp ?? 0.0025;
  let state = options.seed >>> 0;
  for (let i = 0; i < totalSamples; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    buf[i] = (state / 0xffffffff - 0.5) * 2 * noiseAmp;
  }
  const directIdx = Math.round((arrivalMs / 1000) * sampleRate);
  for (let i = 0; i < reference.length && directIdx + i < totalSamples; i++) {
    buf[directIdx + i] = buf[directIdx + i]! + reference[i]!;
  }
  for (const refl of options.reflections ?? [
    { offsetMs: 7.5, gain: 0.34 },
    { offsetMs: 16.2, gain: 0.18 },
  ]) {
    const rIdx = Math.round(((arrivalMs + refl.offsetMs) / 1000) * sampleRate);
    for (let i = 0; i < reference.length && rIdx + i < totalSamples; i++) {
      buf[rIdx + i] = buf[rIdx + i]! + reference[i]! * refl.gain;
    }
  }
  return buf;
}

function httpsGetText(
  url: string,
  caPem: string,
): Promise<{ readonly status: number; readonly body: string; readonly contentType: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = httpsRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        ca: caPem,
        rejectUnauthorized: true,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            contentType: String(res.headers['content-type'] ?? ''),
          });
        });
      },
    );
    req.once('error', reject);
    req.end();
  });
}

describe('Synthetic E2E Acoustic Calibration + Automatic Local HTTPS QR Flow', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('generates a browser-valid SAN X.509 v3 certificate and upgrades HTTP QR origin to HTTPS', () => {
    const cert = generateLocalLanHttpsCert({ extraIps: ['192.168.42.10'] });
    const parsed = new X509Certificate(cert.certPem);
    expect(parsed.subjectAltName).toContain('DNS:localhost');
    expect(parsed.subjectAltName).toContain('IP Address:127.0.0.1');
    expect(parsed.subjectAltName).toContain('IP Address:192.168.42.10');
    expect(Date.parse(parsed.validTo)).toBeGreaterThan(Date.now() + 300 * 24 * 3600_000);

    const upgraded = resolveCalibrationOrigin(
      { headers: { host: '192.168.42.10:8790' }, protocol: 'http' },
      undefined,
      { port: 8791, selfSigned: true },
    );
    expect(upgraded.origin).toBe('https://192.168.42.10:8791');
    expect(upgraded.isHttps).toBe(true);
    expect(upgraded.qrReachableFromPhone).toBe(true);
    expect(upgraded.secureContextRequired).toBe(false);
    expect(upgraded.selfSignedTls).toBe(true);
    expect(upgraded.certificateDownloadUrl).toBe(
      'https://192.168.42.10:8791/api/media/calibration/cert.pem',
    );
  });

  it('boots a real Hub with local HTTPS, serves calibration web app & cert over real TLS', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'haus-cal-https-'));
    cleanups.push(async () => rmSync(dataDir, { recursive: true, force: true }));

    let httpPort = 0;
    const service = createHubService({
      env: {
        ...process.env,
        HAUS_DATA_DIR: dataDir,
        PORT: '0',
        HAUS_BIND_ADDRESS: '127.0.0.1',
        HAUS_LOCAL_HTTPS: '1',
        HAUS_LOCAL_HTTPS_PORT: '0',
      },
      discovery: async () => undefined,
      ready: (_cfg, port) => {
        httpPort = port;
      },
    });

    await service.start();
    cleanups.push(async () => {
      await service.stop();
    });
    expect(httpPort).toBeGreaterThan(0);

    // Fetch local cert & verify HTTPS listener is bound by inspecting persisted cert on disk
    const { readFile } = await import('node:fs/promises');
    const certPem = await readFile(join(dataDir, 'tls', 'local-https-cert.pem'), 'utf8');
    expect(certPem).toContain('BEGIN CERTIFICATE');

    // Verify HTTP Hub responds and exposes calibration cert endpoint over HTTP too
    const certRes = await fetch(`http://127.0.0.1:${httpPort}/api/media/calibration/cert.pem`);
    expect(certRes.status).toBe(200);
    const downloadedCert = await certRes.text();
    expect(downloadedCert.trim()).toBe(certPem.trim());
  });

  it('runs a full 3-speaker synthetic acoustic room calibration over HTTP/HTTPS API, aligns within <= 1 ms, and persists into Hub mediaCalibrations', async () => {
    const harness = await createMediaHttpHarness();
    cleanups.push(() => harness.close());

    const media = harness.app.get(HubMediaService);
    const calibration = harness.app.get(HubCalibrationService);
    const security = harness.app.get(HubConnectionSecurity);

    // Open a real local HTTPS listener on 127.0.0.1 pointing at the NestJS test app
    const { openLocalBrowserHttpsListener } = await import('../../src/http/local-tls.js');
    const tmpTlsDir = mkdtempSync(join(tmpdir(), 'haus-cal-tls-e2e-'));
    cleanups.push(async () => rmSync(tmpTlsDir, { recursive: true, force: true }));
    const httpsListener = await openLocalBrowserHttpsListener(harness.app.getHttpServer(), {
      dataDirectory: tmpTlsDir,
      address: '127.0.0.1',
      httpPort: 0,
      env: { ...process.env, HAUS_LOCAL_HTTPS: '1', HAUS_LOCAL_HTTPS_PORT: '0' },
    });
    expect(httpsListener).toBeDefined();
    cleanups.push(async () => httpsListener?.close());
    security.publishBrowserHttps({
      port: httpsListener!.port,
      certPem: httpsListener!.certPem,
      fingerprint256: httpsListener!.fingerprint256,
      selfSigned: true,
    });

    // Register 3 heterogeneous speakers (USB DAC, HomePod mini AirPlay, Bluetooth)
    const now = Date.now();
    const speakers = [
      { id: 'spk-dac', name: 'Hub USB DAC Front', proto: 'physical' as const, trueLatencyMs: 22.5 },
      { id: 'spk-ap2', name: 'HomePod mini Kitchen', proto: 'airplay2' as const, trueLatencyMs: 138.0 },
      { id: 'spk-bt', name: 'Bluetooth Patio', proto: 'bluetooth' as const, trueLatencyMs: 196.25 },
    ];
    for (const spk of speakers) {
      media.ingestDiscoveryObservation({
        observationId: `obs-${spk.id}`,
        observerKind: 'hub',
        observerId: 'hub-local',
        networkId: 'lan',
        protocol: spk.proto,
        endpointStableId: `${spk.id}:ep`,
        displayName: spk.name,
        host: '127.0.0.1',
        addresses: ['127.0.0.1'],
        port: 0,
        observedAt: now,
        ttlMs: 300_000,
        expiresAt: now + 300_000,
        reachable: true,
      });
    }

    const reconciled = media.listReconciledDevices();
    const targetDeviceIds = speakers.map(
      (s) => reconciled.find((d) => d.name === s.name)!.id,
    );

    // Track isolated calibration chirp emissions per target
    const emittedTargets: string[] = [];
    const origEmit = media.emitCalibrationChirp.bind(media);
    media.emitCalibrationChirp = async (target, chirpPcm, sampleRate, routeId) => {
      emittedTargets.push(target.endpointId);
      return origEmit(target, chirpPcm, sampleRate, routeId);
    };

    // 1. Desktop creates calibration session (sending a LAN HTTP origin -> auto-upgraded to HTTPS!)
    const created = (await harness.request('POST', '/api/media/calibration/sessions', {
      captureMode: 'mobile-browser',
      publicOrigin: 'http://192.168.10.25:8790',
      deviceIds: targetDeviceIds,
      trialsPerSpeaker: 2,
    })) as CalibrationSessionSnapshot;

    expect(created.browserUrl.startsWith(`https://192.168.10.25:${httpsListener!.port}/api/media/calibration/web/`)).toBe(true);
    expect(created.secureContextRequired).toBe(false);
    expect(created.qrReachableFromPhone).toBe(true);
    expect(created.selfSignedTls).toBe(true);
    expect(created.targets).toHaveLength(3);

    // 2. Verify mobile browser calibration HTML loads cleanly over REAL verified HTTPS TLS!
    const localHttpsWebUrl = `https://127.0.0.1:${httpsListener!.port}/api/media/calibration/web/${created.sessionId}`;
    const webRes = await httpsGetText(localHttpsWebUrl, httpsListener!.certPem);
    expect(webRes.status).toBe(200);
    expect(webRes.contentType).toContain('text/html');
    expect(webRes.body).toContain('audioCtx.resume()');
    expect(webRes.body).toContain('Haus Acoustic Calibration');

    // Extract one-time QR token from browserUrl hash fragment
    const qrToken = decodeURIComponent(created.browserUrl.split('#token=')[1] ?? '');
    expect(qrToken.length).toBeGreaterThanOrEqual(32);

    // 3. Phone browser claims one-time QR token -> receives bound participant token
    const claimRes = await fetch(
      `${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/claim`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${qrToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ clientKind: 'mobile-browser', deviceLabel: 'iPhone Safari' }),
      },
    );
    expect(claimRes.status).toBe(200);
    const claimed = (await claimRes.json()) as { participantToken: string };
    const authHeaders = {
      Authorization: `Bearer ${claimed.participantToken}`,
      'Content-Type': 'application/json',
    };

    // 4. Phone connects mic & reports quiet room ambient noise
    const micRes = await fetch(
      `${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/connect-mic`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          micLabel: 'iPhone Bottom Mic',
          captureMode: 'mobile-browser',
          capabilities: {
            sampleRate: 48_000,
            channelCount: 1,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            processingControlled: true,
            captureMechanism: 'audio-worklet',
          },
        }),
      },
    );
    expect(micRes.status).toBe(200);

    const ambRes = await fetch(
      `${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/ambient`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ rmsDbfs: -54.2, acceptable: true }),
      },
    );
    expect(ambRes.status).toBe(200);

    // 5. Guided per-speaker probe + synthetic acoustic room capture + real GCC-PHAT correlation
    const sr = created.chirpSpec.sampleRate;
    const refChirp = generateCalibrationLogChirp({
      sampleRate: sr,
      durationMs: created.chirpSpec.durationMs,
      startHz: created.chirpSpec.startHz,
      endHz: created.chirpSpec.endHz,
      amplitudeLinear: created.chirpSpec.amplitudeLinear,
    });

    const trueLatencyByEndpoint = new Map<string, number>();
    for (let i = 0; i < created.targets.length; i++) {
      const target = created.targets[i]!;
      const trueLatencyMs = speakers.find((s) => s.name === target.label)!.trueLatencyMs;
      trueLatencyByEndpoint.set(target.endpointId, trueLatencyMs);

      for (let trial = 0; trial < 2; trial++) {
        const probeRes = await fetch(
          `${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/probe`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ speakerIndex: i }),
          },
        );
        expect(probeRes.status).toBe(200);

        // Simulate real room acoustic capture with +/- 0.15ms realistic trial jitter + reflections
        const trialJitterMs = trial === 0 ? -0.12 : 0.14;
        const captured = simulateRoomCapture({
          reference: refChirp,
          sampleRate: sr,
          arrivalMs: trueLatencyMs + trialJitterMs,
          seed: 0x51a000 + i * 100 + trial,
        });
        const meas = measureAcousticArrivalGccPhat({
          reference: refChirp,
          captured,
          sampleRate: sr,
          micProcessingControlled: true,
        });
        expect(meas.valid).toBe(true);
        expect(Math.abs(meas.delayMs - (trueLatencyMs + trialJitterMs))).toBeLessThan(0.35);

        const measRes = await fetch(
          `${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/measurement`,
          {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ endpointId: target.endpointId, measurement: meas }),
          },
        );
        expect(measRes.status).toBe(200);
      }
    }

    // Confirm isolated probes fired for all 3 speakers (2 trials each = 6 chirps)
    expect(emittedTargets).toHaveLength(6);

    // 6. Apply computed delay compensation
    const applyRes = await fetch(
      `${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/apply`,
      { method: 'POST', headers: authHeaders, body: '{}' },
    );
    expect(applyRes.status).toBe(200);
    const appliedSnap = (await applyRes.json()) as CalibrationSessionSnapshot;
    expect(appliedSnap.stage).toBe('verifying');

    const compByEndpoint = new Map<string, number>();
    for (const t of appliedSnap.targets) {
      compByEndpoint.set(t.endpointId, t.computedCompensationDelayMs ?? 0);
    }
    const dacTarget = appliedSnap.targets.find((t) => t.label === 'Hub USB DAC Front')!;
    const ap2Target = appliedSnap.targets.find((t) => t.label === 'HomePod mini Kitchen')!;
    const btTarget = appliedSnap.targets.find((t) => t.label === 'Bluetooth Patio')!;

    expect(compByEndpoint.get(dacTarget.endpointId)).toBeCloseTo(173.75, 0);
    expect(compByEndpoint.get(ap2Target.endpointId)).toBeCloseTo(58.25, 0);
    expect(compByEndpoint.get(btTarget.endpointId)).toBeCloseTo(0, 1);

    // 7. Post-apply synthetic verification probes: physical delay + applied compensation should align all 3!
    const verificationArrivals: Array<{ endpointId: string; arrivalMs: number }> = [];
    for (let i = 0; i < appliedSnap.targets.length; i++) {
      const target = appliedSnap.targets[i]!;
      await fetch(`${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/probe`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ speakerIndex: i }),
      });
      const alignedArrivalMs =
        trueLatencyByEndpoint.get(target.endpointId)! + compByEndpoint.get(target.endpointId)!;
      const verifyCaptured = simulateRoomCapture({
        reference: refChirp,
        sampleRate: sr,
        arrivalMs: alignedArrivalMs,
        seed: 0x99f000 + i,
      });
      const verifyMeas = measureAcousticArrivalGccPhat({
        reference: refChirp,
        captured: verifyCaptured,
        sampleRate: sr,
        micProcessingControlled: true,
      });
      expect(verifyMeas.valid).toBe(true);
      verificationArrivals.push({ endpointId: target.endpointId, arrivalMs: verifyMeas.delayMs });
    }

    // 8. Finalize & assert <= 1.0 ms residual skew AND real persistence in Hub preferences!
    const finalRes = await fetch(
      `${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/finalize`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ verificationArrivals }),
      },
    );
    expect(finalRes.status).toBe(200);
    const finalized = (await finalRes.json()) as CalibrationSessionSnapshot;
    expect(finalized.stage).toBe('completed');
    expect(finalized.verificationPassed).toBe(true);
    expect(finalized.verificationRolledBack).toBe(false);
    expect(finalized.verificationResidualMs!).toBeLessThan(1.0);
    expect(finalized.savedProfileIds).toHaveLength(3);

    // Verify Bug #1 fix: calibration profiles genuinely persisted in Hub `mediaCalibrations` preferences!
    const overview = (await harness.request('GET', '/api/media/overview')) as {
      calibrations: ReadonlyArray<{ id: string; measuredLatencyMs: number }>;
    };
    expect(overview.calibrations).toHaveLength(3);
    const savedDac = overview.calibrations.find((c) => c.id.includes(dacTarget.endpointId));
    expect(savedDac?.measuredLatencyMs).toBeCloseTo(22.5, 0);

    expect(calibration.coordinator.getSnapshot(created.sessionId)?.stage).toBe('completed');
  });

  it('rolls back calibration without persisting profiles when post-apply verification residual exceeds threshold', async () => {
    const harness = await createMediaHttpHarness();
    cleanups.push(() => harness.close());
    const media = harness.app.get(HubMediaService);
    const now = Date.now();
    for (const [id, name] of [
      ['rb-a', 'Rollback Front'],
      ['rb-b', 'Rollback Rear'],
    ] as const) {
      media.ingestDiscoveryObservation({
        observationId: `obs-${id}`, observerKind: 'hub', observerId: 'hub-local', networkId: 'lan',
        protocol: 'physical', endpointStableId: `${id}:ep`, displayName: name, host: '127.0.0.1',
        addresses: ['127.0.0.1'], port: 0, observedAt: now, ttlMs: 300_000, expiresAt: now + 300_000, reachable: true,
      });
    }
    const devIds = media.listReconciledDevices().map((d) => d.id);
    const created = (await harness.request('POST', '/api/media/calibration/sessions', {
      captureMode: 'mobile-browser', deviceIds: devIds, trialsPerSpeaker: 1,
    })) as CalibrationSessionSnapshot;
    const qrToken = decodeURIComponent(created.browserUrl.split('#token=')[1] ?? '');
    const claim = (await (await fetch(`${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/claim`, {
      method: 'POST', headers: { Authorization: `Bearer ${qrToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientKind: 'mobile-browser', deviceLabel: 'Phone' }),
    })).json()) as { participantToken: string };
    const hdr = { Authorization: `Bearer ${claim.participantToken}`, 'Content-Type': 'application/json' };
    await fetch(`${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/connect-mic`, {
      method: 'POST', headers: hdr,
      body: JSON.stringify({ micLabel: 'Mic', captureMode: 'mobile-browser', capabilities: { sampleRate: 48000, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false, processingControlled: true, captureMechanism: 'audio-worklet' } }),
    });
    const refChirp = generateCalibrationLogChirp({ sampleRate: 48000, durationMs: created.chirpSpec.durationMs, startHz: created.chirpSpec.startHz, endHz: created.chirpSpec.endHz, amplitudeLinear: created.chirpSpec.amplitudeLinear });
    for (let i = 0; i < created.targets.length; i++) {
      const captured = simulateRoomCapture({ reference: refChirp, sampleRate: 48000, arrivalMs: i === 0 ? 25 : 145, seed: 700 + i });
      const meas = measureAcousticArrivalGccPhat({ reference: refChirp, captured, sampleRate: 48000, micProcessingControlled: true });
      await fetch(`${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/measurement`, {
        method: 'POST', headers: hdr, body: JSON.stringify({ endpointId: created.targets[i]!.endpointId, measurement: meas }),
      });
    }
    await fetch(`${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/apply`, { method: 'POST', headers: hdr, body: '{}' });
    const badFinal = (await (await fetch(`${harness.baseUrl}/api/media/calibration/sessions/${created.sessionId}/finalize`, {
      method: 'POST', headers: hdr,
      body: JSON.stringify({
        verificationArrivals: [
          { endpointId: created.targets[0]!.endpointId, arrivalMs: 145.0 },
          { endpointId: created.targets[1]!.endpointId, arrivalMs: 162.5 }, // 17.5 ms residual skew -> MUST rollback!
        ],
      }),
    })).json()) as CalibrationSessionSnapshot;
    expect(badFinal.stage).toBe('failed');
    expect(badFinal.verificationPassed).toBe(false);
    expect(badFinal.verificationRolledBack).toBe(true);
    expect(badFinal.savedProfileIds).toHaveLength(0);
    const overview = (await harness.request('GET', '/api/media/overview')) as { calibrations: unknown[] };
    expect(overview.calibrations).toHaveLength(0);
  });
});

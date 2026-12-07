/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { vi } from 'vitest';
import type { MediaDiscoveryObservation } from '@haus/core/media';
import { AuthGuard } from '../../src/auth/auth.guard.js';
import { HubAuthService } from '../../src/auth/service.js';
import { HUB_AUTH_SERVICE } from '../../src/auth/tokens.js';
import { CamerasController } from '../../src/camera/camera.controller.js';
import { DefaultCameraService } from '../../src/camera/camera.service.js';
import { CAMERA_SERVICE } from '../../src/camera/tokens.js';
import { HubConnectionSecurity } from '../../src/http/security.js';
import { HubBluetoothService } from '../../src/media/bluetooth.service.js';
import { MediaCalibrationPublicController } from '../../src/media/calibration/public.controller.js';
import { HubCalibrationService } from '../../src/media/calibration/service.js';
import { MediaSyncAndBluetoothController } from '../../src/media/calibration/sync-bt.controller.js';
import { MediaController } from '../../src/media/media.controller.js';
import { MediaAirPlayPairingController } from '../../src/media/airplay/controller.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from '../../src/media/media.service.js';
import { NativeUplinkController } from '../../src/media/uplink/controller.js';
import { NativeUplinkService } from '../../src/media/uplink/service.js';
import {
  PREFERENCES_SERVICE,
  type IPreferencesService,
} from '../../src/preferences/preferences.controller.js';
import { DefaultPreferencesService } from '../../src/preferences/preferences.service.js';

export function makeSineStereoInterleaved(
  freqHz: number,
  frames: number,
  sampleRate = 48000,
): Float32Array {
  const out = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    const s = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 0.45;
    out[i * 2] = s;
    out[i * 2 + 1] = s;
  }
  return out;
}

export function rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  return Math.sqrt(sum / samples.length);
}

export function estimateDominantZeroCrossHz(
  interleaved: Float32Array,
  channels: number,
  sampleRate = 48000,
): number {
  const frames = Math.floor(interleaved.length / channels);
  if (frames < 200) return 0;
  let crossings = 0;
  for (let f = 1; f < frames; f++) {
    const a = interleaved[(f - 1) * channels]!;
    const b = interleaved[f * channels]!;
    if ((a < 0 && b >= 0) || (a >= 0 && b < 0)) crossings++;
  }
  const durationSec = frames / sampleRate;
  return crossings / (2 * durationSec);
}

/**
 * Goertzel DFT energy probe at an exact frequency `targetHz` on one channel of interleaved PCM.
 */
export function goertzelMagnitude(
  interleaved: Float32Array,
  channels: number,
  channelIdx: number,
  targetHz: number,
  sampleRate = 48000,
): number {
  const frames = Math.floor(interleaved.length / channels);
  if (frames === 0) return 0;
  const omega = (2 * Math.PI * targetHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let f = 0; f < frames; f++) {
    const x = interleaved[f * channels + channelIdx] ?? 0;
    s0 = x + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return Math.sqrt(Math.max(0, power)) / frames;
}

export function makeObservation(
  id: string,
  protocol: MediaDiscoveryObservation['protocol'],
  host: string,
  port: number,
  displayName: string,
  extra?: Partial<MediaDiscoveryObservation>,
): MediaDiscoveryObservation {
  const now = Date.now();
  return {
    observationId: `obs-${id}`,
    observerKind: 'hub',
    observerId: 'hub-prod-test',
    homeId: 'home-alpha',
    networkId: 'lan-isolated',
    protocol,
    endpointStableId: `stable-${id}`,
    displayName,
    host,
    addresses: [host],
    port,
    observedAt: now,
    ttlMs: 300_000,
    expiresAt: now + 300_000,
    reachable: true,
    ...extra,
  };
}

export function generateWebmOpusToneFixture(freqHz: number, durationSec: number): Buffer {
  return execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${freqHz}:sample_rate=48000:duration=${durationSec}`,
    '-af',
    'volume=4.0',
    '-c:a',
    'libopus',
    '-b:a',
    '64k',
    '-f',
    'webm',
    'pipe:1',
  ]);
}

export async function bootIsolatedMediaHub(
  cleanups: Array<() => Promise<void>>,
  options?: {
    readonly hubId?: string;
    readonly homeId?: string;
    readonly hubName?: string;
    readonly apiToken?: string;
    readonly prefsValue?: Record<string, unknown>;
  },
) {
  const authService = new HubAuthService({
    hubId: options?.hubId ?? 'hub-prod-test',
    homeId: options?.homeId ?? 'home-alpha',
    hubName: options?.hubName ?? 'Narnia Test Hub',
    apiToken: options?.apiToken ?? 'admin-tok',
  });
  const preferences: IPreferencesService = {
    get: vi.fn().mockResolvedValue({ value: options?.prefsValue ?? {} }),
    update: vi.fn(),
  } as unknown as IPreferencesService;

  const mediaService = new HubMediaService(authService, preferences);

  const cameraService = new DefaultCameraService(
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    preferences,
    mediaService,
  );
  cameraService.registerCamera({
    id: 'camera.narnia_door',
    name: 'Narnia Test Door',
    source: 'rtsp://127.0.0.1:0/disabled',
    available: true,
    hasAudio: true,
  });

  const mod = await Test.createTestingModule({
    controllers: [MediaController, CamerasController, NativeUplinkController],
    providers: [
      NativeUplinkService,
      { provide: HUB_AUTH_SERVICE, useValue: authService },
      { provide: HUB_MEDIA_SERVICE, useValue: mediaService },
      { provide: CAMERA_SERVICE, useValue: cameraService },
      { provide: PREFERENCES_SERVICE, useValue: preferences },
      AuthGuard,
    ],
  }).compile();

  const adapter = new FastifyAdapter();
  adapter.getInstance().addContentTypeParser(/^audio\//i, (_req, payload, done) => done(null, payload));
  adapter
    .getInstance()
    .addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));
  const app = mod.createNestApplication<NestFastifyApplication>(adapter);
  const uplinks = app.get(NativeUplinkService);
  app.getHttpServer().on('upgrade', (req, socket, head) => {
    if (!uplinks.handleUpgrade(req, socket, head)) socket.destroy();
  });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address();
  if (!addr || typeof addr === 'string') throw new Error('missing_listen_address');

  cleanups.push(async () => {
    await app.close();
  });

  return {
    app,
    authService,
    mediaService,
    cameraService,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

/**
 * Boots an isolated Fastify/NestJS media + calibration + preferences HTTP server
 * using real `DefaultPreferencesService` validation (no mock shortcuts).
 */
export async function createMediaHttpHarness(options?: {
  readonly hubId?: string;
  readonly homeId?: string;
  readonly apiToken?: string;
}) {
  const apiToken = options?.apiToken ?? 'admin-media-test-tok';
  const authService = new HubAuthService({
    hubId: options?.hubId ?? 'hub-local',
    homeId: options?.homeId ?? 'home-alpha',
    hubName: 'Haus Calibration Test Hub',
    apiToken,
  });
  const preferences = new DefaultPreferencesService();
  const connectionSecurity = new HubConnectionSecurity();
  const mediaService = new HubMediaService(authService, preferences);
  const bluetoothService = new HubBluetoothService(authService, mediaService);
  const calibrationService = new HubCalibrationService(
    mediaService,
    bluetoothService,
    preferences,
  );

  const mod = await Test.createTestingModule({
    controllers: [
      MediaController,
      MediaAirPlayPairingController,
      MediaSyncAndBluetoothController,
      MediaCalibrationPublicController,
    ],
    providers: [
      { provide: HUB_AUTH_SERVICE, useValue: authService },
      { provide: HubConnectionSecurity, useValue: connectionSecurity },
      { provide: PREFERENCES_SERVICE, useValue: preferences },
      { provide: HubMediaService, useValue: mediaService },
      { provide: HUB_MEDIA_SERVICE, useValue: mediaService },
      { provide: HubBluetoothService, useValue: bluetoothService },
      { provide: HubCalibrationService, useValue: calibrationService },
      AuthGuard,
    ],
  }).compile();

  const adapter = new FastifyAdapter();
  const app = mod.createNestApplication<NestFastifyApplication>(adapter);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address();
  if (!addr || typeof addr === 'string') throw new Error('missing_listen_address');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    app,
    baseUrl,
    authToken: apiToken,
    preferences,
    connectionSecurity,
    mediaService,
    bluetoothService,
    calibrationService,
    async request(method: string, path: string, body?: unknown): Promise<unknown> {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${apiToken}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${method} ${path}: ${text}`);
      }
      if (!text) return undefined;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return text;
      }
    },
    async close(): Promise<void> {
      await app.close();
    },
  };
}

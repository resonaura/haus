/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  admitCameraWorkload,
  buildCapabilityManifest,
  cameraEvidenceFromDiscovery,
  classifyCameraWorkload,
  EMBEDDED_TARGET_HARDWARE,
  hapServiceCode,
  type CameraEvidence,
  type HubDescriptor,
  type CameraSignal,
} from '../../src/capabilities/index.js';

interface Vector {
  readonly name: string;
  readonly evidence: CameraEvidence;
  readonly signals: readonly CameraSignal[];
}

interface AdvertVector {
  readonly name: string;
  readonly details: Readonly<Record<string, string>>;
  readonly camera: boolean;
}

// Shared with the C classifier through packages/native/tools/camera.ts.
const { evidence: vectors, adverts } = JSON.parse(
  readFileSync(new URL('./camera-vectors.json', import.meta.url), 'utf8'),
) as { readonly evidence: readonly Vector[]; readonly adverts: readonly AdvertVector[] };

const hub: HubDescriptor = {
  hubId: 'hub-1',
  productModel: 'test',
  firmwareVersion: '1.0.0',
  apiVersion: 1,
  protocols: {},
};

describe('camera workload classification (Phase 78 §51)', () => {
  it.each(vectors.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    const result = classifyCameraWorkload(vector.evidence);
    expect(result.signals).toEqual(vector.signals);
    expect(result.camera).toBe(vector.signals.length > 0);
  });

  it.each(adverts.map((v) => [v.name, v] as const))('advertisement %s', (_name, vector) => {
    expect(classifyCameraWorkload(cameraEvidenceFromDiscovery(vector)).camera).toBe(vector.camera);
  });

  it('parses HAP service types without accepting other UUID bases', () => {
    expect(hapServiceCode('110')).toBe(0x110);
    expect(hapServiceCode('00000204-0000-1000-8000-0026bb765291')).toBe(0x204);
    expect(hapServiceCode('00000110-0000-1000-8000-000000000000')).toBeUndefined();
    expect(hapServiceCode(0x21a)).toBe(0x21a);
  });

  it('reads only protocol facts from discovery, never the advertised name', () => {
    expect(
      cameraEvidenceFromDiscovery({
        details: { serviceType: '_matterc._udp.local.', DT: '322', name: 'Desk lamp' },
      }),
    ).toEqual({ serviceTypes: ['_matterc._udp.local.'], matterDeviceTypes: [322] });
    expect(
      cameraEvidenceFromDiscovery({ details: { serviceType: '_hap._tcp.local.', ci: '17' } }),
    ).toEqual({ serviceTypes: ['_hap._tcp.local.'], homekitCategory: 17 });
    // A `ci` key on an unrelated service is not a HomeKit category.
    expect(
      classifyCameraWorkload(
        cameraEvidenceFromDiscovery({ details: { serviceType: '_http._tcp', ci: '17' } }),
      ).camera,
    ).toBe(false);
    expect(
      classifyCameraWorkload(cameraEvidenceFromDiscovery({ details: { name: 'IP Camera 4K' } }))
        .camera,
    ).toBe(false);
  });

  it('refuses camera workloads on Nano and Mini and admits them on media-capable Hubs', () => {
    const evidence: CameraEvidence = { homekitCategory: 17 };
    for (const [target, hardware] of Object.entries(EMBEDDED_TARGET_HARDWARE)) {
      const manifest = buildCapabilityManifest({ hub, hardware, runtime: {} });
      const admission = admitCameraWorkload(manifest, evidence);
      expect(admission.admitted, target).toBe(false);
      if (!admission.admitted) expect(admission.reason).toBe('camera_workload_unsupported');
      // Non-camera devices are never affected by camera admission.
      expect(admitCameraWorkload(manifest, { matterDeviceTypes: [257] }).admitted).toBe(true);
    }
    const os = buildCapabilityManifest({
      hub,
      hardware: { platform: 'os', radios: ['wifi'], mediaCapable: true },
      runtime: {
        'hub.core': { state: 'available' },
        'device.discovery': { state: 'available' },
        'camera.discovery': { state: 'available' },
        'camera.live': { state: 'available' },
      },
    });
    expect(admitCameraWorkload(os, evidence).admitted).toBe(true);
  });

  it('points to the one cluster Hub that serves cameras', () => {
    const manifest = buildCapabilityManifest({
      hub: { ...hub, productModel: 'nano-wroom' },
      hardware: EMBEDDED_TARGET_HARDWARE['nano-wroom']!,
      runtime: {},
      delegated: { 'camera.live': { kind: 'cluster', id: 'air-1' } },
    });
    const admission = admitCameraWorkload(manifest, { serviceTypes: ['_rtsp._tcp'] });
    expect(admission).toMatchObject({ admitted: false, delegateTo: 'air-1' });
  });
});

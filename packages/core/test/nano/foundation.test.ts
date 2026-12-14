/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  nanoButtonAction,
  parseSetupCode,
  redactSetupCode,
} from '../../src/commissioning/index.js';
import { detectSetupCodeFormat } from '../../src/transport/onboarding-codes.js';
import {
  ResourcePlacementScheduler,
  type HubPlacementNode,
  type PlacementWorkload,
} from '../../src/cluster/index.js';

describe('Nano claims', () => {
  const proof = Buffer.alloc(16, 252).toString('base64url');
  const qr = 'HAUSNANO:v1;id=1234567890abcdef;ble=HN-H2AD;pop=' + proof + ';fp=123456ab;t=ble';
  it('uses a single-use proof without sending it into generic commissioning or JSON', () => {
    const result = parseSetupCode(qr);
    expect(result.nano?.bleName).toBe('HN-H2AD');
    expect(JSON.stringify(result)).not.toContain(proof);
    expect(redactSetupCode(result).nano).toBeUndefined();
    expect(result.nano?.takeProof()).toEqual(proof);
    expect(() => result.nano?.takeProof()).toThrow();
    expect(detectSetupCodeFormat(qr)).toMatchObject({ valid: false, protocol: 'haus-nano' });
    expect(() => parseSetupCode(qr, { contextProtocol: 'improv' })).toThrow();
  });
  it('rejects noncanonical or ambiguous proofs without echoing them', () => {
    for (const input of [
      qr + ';pop=' + proof,
      qr.replace(proof, proof.slice(0, -1) + 'B'),
      qr.replace(proof, 'A'.repeat(26)),
      qr.replace('v1', 'v2'),
    ]) {
      expect(() => parseSetupCode(input)).toThrow(/^Invalid Haus Nano QR code$/);
    }
  });
  it('separates startup recovery from network reset and erase confirmation', () => {
    const action = (heldMs: number, boot = false, claimed = true, clicks = 1) =>
      nanoButtonAction({ heldMs, boot, claimed, clicks });
    expect(action(5000)).toBe('wifi-reset');
    expect(action(11999)).toBeUndefined();
    expect(action(12000)).toBe('confirm-erase');
    expect(action(12000, true)).toBe('recovery');
    expect(action(300, false, false, 3)).toBe('open-softap');
    expect(action(300, false, true, 3)).toBeUndefined();
  });
});

it('checks actual capacity before preference or batch admission', () => {
  const scheduler = new ResourcePlacementScheduler();
  const node: HubPlacementNode = {
    hubId: 'nano',
    name: 'Nano',
    available: true,
    isWeakHub: true,
    currentLoad: { assignedWorkloadCount: 0, reservedMemoryMb: 0, reservedStorageGb: 0 },
    capacity: {
      cpuCores: 2,
      cpuArch: 'riscv32',
      memoryBytes: 8 * 1024 ** 2,
      storageAvailableBytes: 32 * 1024 ** 2,
      hasHardwareTranscoder: false,
      attachedRadios: ['thread'],
      execution: {
        kind: 'nano',
        continuous: true,
        ble: true,
        internet: false,
        runtimes: ['native'],
        lanSegment: 'home',
      },
    },
  };
  const job: PlacementWorkload = {
    id: 'a',
    name: 'rule',
    kind: 'automation',
    userPreferredHubId: node.hubId,
    requirements: {
      runtime: 'native',
      targets: ['nano', 'mobile'],
      continuous: true,
      minMemoryMb: 5,
      lanSegment: 'home',
    },
  };
  expect(scheduler.scheduleBatch([job, { ...job, id: 'b' }], [node]).assignedCount).toBe(1);
  for (const extra of [
    { requiresInternet: true },
    { runtime: 'python' as const },
    { runtime: undefined },
    { lanSegment: 'away' },
    { requiredArch: 'xtensa' as const },
    { minStorageGb: 0.04 },
  ]) {
    expect(
      scheduler.scheduleWorkload({ ...job, requirements: { ...job.requirements, ...extra } }, [
        node,
      ]).status,
    ).toBe('rejected');
  }
  expect(scheduler.scheduleWorkload({ ...job, requirements: {} }, [node]).status).toBe('rejected');
  expect(
    scheduler.scheduleWorkload(job, [
      {
        ...node,
        capacity: {
          ...node.capacity,
          execution: {
            kind: 'mobile',
            continuous: true,
            ble: true,
            internet: true,
            runtimes: ['native'],
            lanSegment: 'home',
          },
        },
      },
    ]).status,
  ).toBe('rejected');
});

it('matches Nano WROOM, Nano S3, and Mini workloads by dynamic controller capabilities', () => {
  const scheduler = new ResourcePlacementScheduler();
  const wroom: HubPlacementNode = {
    hubId: 'nano-wroom',
    name: 'Haus Nano WROOM',
    available: true,
    isWeakHub: true,
    currentLoad: { assignedWorkloadCount: 0, reservedMemoryMb: 0, reservedStorageGb: 0 },
    capacity: {
      cpuCores: 2,
      cpuArch: 'xtensa',
      memoryBytes: 512 * 1024,
      storageAvailableBytes: 64 * 1024,
      hasHardwareTranscoder: false,
      attachedRadios: [],
      execution: {
        kind: 'nano',
        continuous: true,
        ble: true,
        internet: false,
        runtimes: ['native', 'declarative-v1'],
        controllers: ['local-http', 'hap-ip', 'matter-wifi-onnet', 'mqtt', 'kitsune-driver-v1'],
        externalThreadBr: true,
        maxRules: 96,
        maxDevices: 24,
        lanSegment: 'home',
      },
    },
  };
  const mini: HubPlacementNode = {
    hubId: 'mini-p4',
    name: 'Haus Mini',
    available: true,
    isWeakHub: true,
    currentLoad: { assignedWorkloadCount: 0, reservedMemoryMb: 0, reservedStorageGb: 0 },
    capacity: {
      cpuCores: 2,
      cpuArch: 'riscv32',
      memoryBytes: 32 * 1024 ** 2,
      storageAvailableBytes: 20 * 1024 ** 2,
      hasHardwareTranscoder: false,
      attachedRadios: ['thread'],
      execution: {
        kind: 'mini',
        continuous: true,
        ble: true,
        internet: false,
        runtimes: ['native', 'declarative-v1', 'wasm'],
        controllers: [
          'local-http',
          'hap-ip',
          'matter-wifi',
          'matter-wifi-onnet',
          'mqtt',
          'kitsune-driver-v1',
          'kitsune-sandbox',
        ],
        externalThreadBr: true,
        maxRules: 192,
        maxDevices: 64,
        lanSegment: 'home',
      },
    },
  };
  const hapJob: PlacementWorkload = {
    id: 'hap-1',
    name: 'HAP controller',
    kind: 'integration',
    requirements: {
      targets: ['nano', 'mini'],
      runtime: 'native',
      requiredController: 'hap-ip',
      continuous: true,
      lanSegment: 'home',
    },
  };
  const matterOnNetJob: PlacementWorkload = {
    id: 'matter-onnet-1',
    name: 'Matter operational controller',
    kind: 'integration',
    requirements: {
      targets: ['nano', 'mini'],
      runtime: 'native',
      requiredController: 'matter-wifi-onnet',
      continuous: true,
      lanSegment: 'home',
    },
  };
  const matterJob: PlacementWorkload = {
    id: 'matter-1',
    name: 'Matter BLE commissioner',
    kind: 'integration',
    requirements: {
      targets: ['nano', 'mini'],
      runtime: 'native',
      requiredController: 'matter-wifi',
      continuous: true,
      lanSegment: 'home',
    },
  };
  expect(scheduler.scheduleWorkload(hapJob, [wroom]).status).toBe('assigned');
  expect(scheduler.scheduleWorkload(matterOnNetJob, [wroom]).status).toBe('assigned');
  expect(scheduler.scheduleWorkload(matterJob, [wroom]).status).toBe('rejected');
  expect(scheduler.scheduleWorkload(matterJob, [wroom, mini]).assignedHubId).toBe('mini-p4');
});

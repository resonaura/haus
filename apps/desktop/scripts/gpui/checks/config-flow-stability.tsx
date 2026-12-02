/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';
import type { ManagementPort } from '@haus/core/transport';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { HausUiProvider } from '@haus/ui/primitives';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import { GpuiAddDeviceModal } from '../../../src/gpui/management/add-device.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required');

async function main(): Promise<void> {
  let flowFetches = 0;
  let submittedPayload: unknown;
  const management: ManagementPort = {
    async management<T = unknown>(req: {
      method: string;
      path: string;
      data?: unknown;
    }): Promise<T> {
      if (req.path.includes('config/config_entries/flow/esphome-1')) {
        if (req.method === 'POST') {
          submittedPayload = req.data;
          return {
            flow_id: 'esphome-1',
            handler: 'esphome',
            type: 'create_entry',
            title: 'foxyir',
          } as T;
        }
        flowFetches += 1;
        return {
          flow_id: 'esphome-1',
          handler: 'esphome',
          type: 'form',
          step_id: 'encryption_key',
          data_schema: [{ name: 'noise_psk', type: 'string', required: true }],
        } as T;
      }
      if (req.path.includes('handlers')) return ['esphome'] as T;
      if (req.path.includes('flow/progress')) return [] as T;
      return {} as T;
    },
  };

  let bumpParent: (() => void) | undefined;
  function Harness() {
    const [tick, setTick] = useState(0);
    bumpParent = () => setTick((n) => n + 1);
    const snapshot = createDemoSnapshot();
    // Simulate LiveHome re-rendering every second with fresh snapshot + fresh callback props.
    return createElement(
      HausUiProvider,
      { mode: 'dark', contentHost: GPUIX_CONTENT_HOST },
      createElement(GpuiAddDeviceModal, {
        snapshot: { ...snapshot, states: [...snapshot.states] },
        demo: false,
        sessionKind: 'haus-hub',
        management,
        initialRequest: {
          mode: 'flow',
          target: { flowId: 'esphome-1', domain: 'esphome', title: 'foxyir' },
        },
        onOpenApps: () => {},
        onClose: () => {},
        onSaved: () => {
          void tick;
        },
      }),
    );
  }

  const root = createTestRoot({ width: 900, height: 720 });
  try {
    root.render(createElement(Harness));
    await new Promise((r) => setTimeout(r, 150));
    root.renderer.flush();
    assert.equal(flowFetches, 1, 'Expected exactly one initial flow fetch');

    const input = root.renderer.findByTestId('flow-field-noise_psk');
    assert(input, 'Expected flow-field-noise_psk input to mount');
    const bounds = root.renderer.getElementBounds(input.id);
    assert(bounds && bounds.width > 0, 'Expected visible input bounds');
    root.renderer.nativeSimulateClick(bounds.x + 12, bounds.y + bounds.height / 2, 0);
    root.renderer.nativeSimulateKeystrokes(input.id, 'foxy-secret-key'.split('').join(' '));
    root.renderer.dispatchNativeEvents();
    await new Promise((r) => setTimeout(r, 60));

    // Churn parent 5 times with new callback & snapshot objects (simulating live Hub ticks).
    for (let i = 0; i < 5; i += 1) {
      bumpParent?.();
      await new Promise((r) => setTimeout(r, 40));
    }

    assert.equal(flowFetches, 1, 'Flow must not re-fetch when parent callbacks/snapshots churn');
    const submitBtn = root.renderer.findByTestId('flow-submit');
    assert(submitBtn, 'Expected flow-submit button');
    const submitBounds = root.renderer.getElementBounds(submitBtn.id);
    assert(submitBounds && submitBounds.width > 0, 'Expected visible submit bounds');
    root.renderer.nativeSimulateClick(
      submitBounds.x + submitBounds.width / 2,
      submitBounds.y + submitBounds.height / 2,
      0,
    );
    root.renderer.dispatchNativeEvents();
    await new Promise((r) => setTimeout(r, 120));

    assert.deepEqual(
      submittedPayload,
      { noise_psk: 'foxy-secret-key' },
      'Typed encryption key must survive parent re-renders and submit cleanly',
    );
    console.log('PASS GPUIX ConfigFlow stability across parent re-renders');
  } finally {
    root.unmount();
  }
}

void main();

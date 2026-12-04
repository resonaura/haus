/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { IntegrationFlowStep } from '@haus/core';
import type { HaConfigFlowBridge } from '@haus/ha/node/flow-bridge';
import type { PersistedIntegrationEntry } from '../entries.js';
import type { HaFlowRuntimeMaintenance } from './runtime-maintenance.js';

type DiscoveryInput = Parameters<HaConfigFlowBridge['triggerDiscovery']>[0];
type ExternalFlowInput = {
  readonly flowId?: string;
  readonly state?: unknown;
  readonly code?: string;
  readonly error?: string;
};

export class HaFlowActions {
  constructor(
    private readonly options: {
      readonly maintenance: HaFlowRuntimeMaintenance;
      readonly ensureStarted: () => Promise<HaConfigFlowBridge | undefined>;
      readonly isDestroyed: () => boolean;
      readonly completeExternal: (input: ExternalFlowInput) => Promise<IntegrationFlowStep>;
      readonly persist: (
        step: IntegrationFlowStep,
        source: string,
      ) => Promise<PersistedIntegrationEntry | undefined>;
    },
  ) {}

  triggerDiscovery(
    input: DiscoveryInput,
  ): Promise<{ readonly outcome: string; readonly step?: IntegrationFlowStep } | undefined> {
    return this.options.maintenance.run(async () => {
      const bridge = await this.options.ensureStarted().catch(() => undefined);
      if (!bridge || this.options.isDestroyed()) return undefined;
      const result = await bridge.triggerDiscovery(input);
      if (this.options.isDestroyed() || !result.step) return result;
      if (result.step.type === 'create_entry' || Boolean(result.step.result?.entryId)) {
        await this.options.persist(result.step, input.protocol);
      }
      return result;
    });
  }

  completeExternal(input: ExternalFlowInput): Promise<IntegrationFlowStep> {
    return this.options.maintenance.run(async () => {
      const bridge = await this.options.ensureStarted();
      if (!bridge) throw Error('ha_flow_runtime_unavailable');
      const step = await this.options.completeExternal(input);
      if (step.type === 'create_entry' || Boolean(step.result?.entryId)) {
        await this.options.persist(step, 'user');
      }
      return step;
    });
  }
}

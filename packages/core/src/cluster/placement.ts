/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type {
  ControllerCapability,
  CpuArchitecture,
  ExecutionKind,
  ExecutionRuntime,
  HubCapacityMetrics,
} from './types.js';

export type WorkloadKind =
  'vision' | 'recording' | 'media' | 'radio' | 'integration' | 'automation' | 'app';

export interface WorkloadRequirements {
  readonly targets?: readonly ExecutionKind[];
  readonly runtime?: ExecutionRuntime;
  readonly continuous?: boolean;
  readonly localOnly?: boolean;
  readonly lanSegment?: string;
  readonly requiresInternet?: boolean;
  readonly requiresBle?: boolean;
  readonly requiredController?: ControllerCapability;
  readonly minCores?: number;
  readonly minMemoryMb?: number;
  readonly minStorageGb?: number;
  readonly requiresHardwareTranscoder?: boolean;
  readonly requiredRadio?: 'zigbee' | 'matter' | 'thread' | 'zwave';
  readonly requiredArch?: CpuArchitecture;
  readonly forbiddenOnWeakHub?: boolean;
}

export interface PlacementWorkload {
  readonly id: string;
  readonly name: string;
  readonly kind: WorkloadKind;
  readonly requirements: WorkloadRequirements;
  readonly userPreferredHubId?: string;
  readonly fallbackHubIds?: readonly string[];
  readonly affinityEndpointIds?: readonly string[];
}

export interface HubPlacementNode {
  readonly hubId: string;
  readonly name: string;
  readonly available: boolean;
  readonly isWeakHub: boolean;
  readonly capacity: HubCapacityMetrics;
  readonly currentLoad: {
    readonly assignedWorkloadCount: number;
    readonly reservedMemoryMb: number;
    readonly reservedStorageGb: number;
  };
}

export interface PlacementDecision {
  readonly workloadId: string;
  readonly assignedHubId?: string;
  readonly status: 'assigned' | 'rejected';
  readonly score?: number;
  readonly reason?: string;
}

export interface PlacementPlan {
  readonly decisions: readonly PlacementDecision[];
  readonly assignedCount: number;
  readonly rejectedCount: number;
  readonly scheduledAt: string;
}

// Existing capacity reports without an execution descriptor describe server Hubs.
// Other executors must be opted into by the workload, even when user-preferred.
export function canHostWorkload(
  node: Pick<HubPlacementNode, 'capacity' | 'isWeakHub' | 'currentLoad'>,
  workload: PlacementWorkload,
): boolean {
  const { capacity, currentLoad } = node;
  const req = workload.requirements;
  const execution = capacity.execution;
  const kind = execution?.kind ?? 'hub';
  if (req.targets ? !req.targets.includes(kind) : kind !== 'hub') return false;
  if ((capacity.cpuArch === 'xtensa' || capacity.cpuArch === 'riscv32') && !execution) return false;
  if ((kind === 'nano' || kind === 'mini') && !req.runtime) return false;
  if (req.runtime && !execution?.runtimes.includes(req.runtime)) return false;
  if (req.requiredController && !execution?.controllers?.includes(req.requiredController))
    return false;
  if (req.continuous && (kind === 'mobile' || !execution?.continuous)) return false;
  if (req.localOnly && kind === 'cloud') return false;
  if (req.lanSegment && (kind === 'cloud' || req.lanSegment !== execution?.lanSegment))
    return false;
  if (req.requiresBle && !execution?.ble) return false;
  if (req.requiresInternet && !execution?.internet) return false;
  if (req.forbiddenOnWeakHub && node.isWeakHub) return false;
  if (req.requiredRadio && !capacity.attachedRadios.includes(req.requiredRadio)) return false;
  if (req.requiresHardwareTranscoder && !capacity.hasHardwareTranscoder) return false;
  if (req.requiredArch && req.requiredArch !== capacity.cpuArch) return false;
  const memory = req.minMemoryMb ?? 0;
  const disk = req.minStorageGb ?? 0;
  return (
    (req.minCores ?? 0) >= 0 &&
    capacity.cpuCores >= (req.minCores ?? 0) &&
    memory >= 0 &&
    disk >= 0 &&
    capacity.memoryBytes >= (currentLoad.reservedMemoryMb + memory) * 1024 ** 2 &&
    capacity.storageAvailableBytes >= (currentLoad.reservedStorageGb + disk) * 1024 ** 3
  );
}

export class ResourcePlacementScheduler {
  scheduleWorkload(
    workload: PlacementWorkload,
    nodes: readonly HubPlacementNode[],
  ): PlacementDecision {
    const candidates: { node: HubPlacementNode; score: number }[] = [];

    for (const node of nodes) {
      if (!node.available) continue;

      if (!canHostWorkload(node, workload)) continue;

      // Compute deterministic score
      let score = 100;

      // User preference bonus
      if (workload.userPreferredHubId === node.hubId) {
        score += 1000;
      } else if (workload.fallbackHubIds?.includes(node.hubId)) {
        const idx = workload.fallbackHubIds.indexOf(node.hubId);
        score += Math.max(0, 500 - idx * 150);
      }

      // Headroom scoring: prefer nodes with lower assigned workload count and more free memory
      score -= node.currentLoad.assignedWorkloadCount * 10;
      const memMb = Math.round(node.capacity.memoryBytes / (1024 * 1024));
      score += Math.min(100, Math.floor(memMb / 1024) * 10);

      candidates.push({ node, score });
    }

    if (candidates.length === 0) {
      return {
        workloadId: workload.id,
        status: 'rejected',
        reason: 'No available hub satisfies all hardware and capacity requirements.',
      };
    }

    // Deterministic sorting: highest score first; if tied, alphabetical by hubId (zero witness needed!)
    candidates.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.node.hubId.localeCompare(b.node.hubId);
    });

    const chosen = candidates[0];
    return {
      workloadId: workload.id,
      assignedHubId: chosen?.node.hubId,
      status: 'assigned',
      score: chosen?.score,
    };
  }

  scheduleBatch(
    workloads: readonly PlacementWorkload[],
    nodes: readonly HubPlacementNode[],
  ): PlacementPlan {
    const mutableNodes: HubPlacementNode[] = nodes.map((n) => ({
      ...n,
      currentLoad: { ...n.currentLoad },
    }));

    const decisions: PlacementDecision[] = [];

    // Sort workloads: radio/hardware/vision workloads first, then general apps
    const sortedWorkloads = [...workloads].sort((a, b) => {
      const priority = (w: PlacementWorkload) => {
        if (w.requirements.requiredRadio) return 1;
        if (w.requirements.forbiddenOnWeakHub) return 2;
        if (w.userPreferredHubId) return 3;
        return 4;
      };
      return priority(a) - priority(b);
    });

    for (const workload of sortedWorkloads) {
      const decision = this.scheduleWorkload(workload, mutableNodes);
      decisions.push(decision);

      if (decision.status === 'assigned' && decision.assignedHubId) {
        const assignedNode = mutableNodes.find((n) => n.hubId === decision.assignedHubId);
        if (assignedNode) {
          const req = workload.requirements;
          const updatedNode: HubPlacementNode = {
            ...assignedNode,
            currentLoad: {
              assignedWorkloadCount: assignedNode.currentLoad.assignedWorkloadCount + 1,
              reservedMemoryMb: assignedNode.currentLoad.reservedMemoryMb + (req.minMemoryMb ?? 0),
              reservedStorageGb:
                assignedNode.currentLoad.reservedStorageGb + (req.minStorageGb ?? 0),
            },
          };
          const nodeIdx = mutableNodes.findIndex((n) => n.hubId === decision.assignedHubId);
          if (nodeIdx !== -1) {
            mutableNodes[nodeIdx] = updatedNode;
          }
        }
      }
    }

    const assignedCount = decisions.filter((d) => d.status === 'assigned').length;
    const rejectedCount = decisions.filter((d) => d.status === 'rejected').length;

    return {
      decisions,
      assignedCount,
      rejectedCount,
      scheduledAt: new Date().toISOString(),
    };
  }
}

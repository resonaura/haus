/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { evaluateCondition } from './evaluator.js';
import {
  ExecutionStatus,
  StepStatus,
  StepType,
  type ActionStep,
  type ExecutionHistoryRecord,
  type HausScene,
  type HausScript,
  type NotificationActionPayload,
  type ScriptAction,
  type ScriptStep,
  type StepExecutionResult,
  type StepTarget,
} from './types.js';

export interface AutomationExecutorEnvironment {
  getEndpointState(endpointId: string, property: string): unknown;
  executeDeviceCommand(
    endpointId: string,
    capability: string,
    command: string,
    params?: Record<string, unknown>,
  ): Promise<void>;
  /**
   * Optional fast path allowing the host runtime to coalesce a scene member's multi-capability
   * target state (e.g. a light's power + brightness + color) into a single atomic device command.
   * Return `true` when handled, or `false` to fall back to per-capability commands.
   */
  applySceneMember?(
    endpointId: string,
    targetState: Readonly<Record<string, unknown>>,
    transitionSeconds?: number,
    signal?: AbortSignal,
  ): Promise<boolean>;
  /**
   * Optional per-member deadline (ms) for parallel scene execution so one unreachable device
   * cannot stall scene completion or starve mode="single" automations.
   */
  readonly sceneMemberTimeoutMs?: number;
  /** Says how the scene ended, if it can. A scene that lost a device is not done. */
  activateScene(sceneId: string, signal?: AbortSignal): Promise<ExecutionStatus | void>;
  callScript(
    scriptId: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ExecutionStatus | void>;
  sendNotification(payload: NotificationActionPayload): Promise<void>;
  now(): Date;
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
}

export class ExecutionHistoryRingBuffer {
  private readonly records: ExecutionHistoryRecord[] = [];

  constructor(private readonly maxCapacity: number = 200) {}

  record(record: ExecutionHistoryRecord): void {
    if (this.records.length >= this.maxCapacity) {
      this.records.shift();
    }
    this.records.push(record);
  }

  list(sourceId?: string): readonly ExecutionHistoryRecord[] {
    if (!sourceId) return [...this.records];
    return this.records.filter((r) => r.sourceId === sourceId);
  }

  clear(): void {
    this.records.length = 0;
  }
}

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('Execution was aborted.');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timer);
      reject(new Error('Execution was aborted.'));
    }

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function raceSceneMember(
  work: (memberSignal?: AbortSignal) => Promise<void>,
  timeoutMs: number | undefined,
  parentSignal?: AbortSignal,
): Promise<void> {
  if (parentSignal?.aborted) throw new Error('Scene execution aborted.');
  const hasTimeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0;
  if (!hasTimeout && !parentSignal) {
    return work(undefined);
  }

  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;

  const raceLimit = new Promise<never>((_, reject) => {
    if (parentSignal) {
      onParentAbort = () => {
        const err = new Error('Scene execution aborted.');
        ctrl.abort(err);
        reject(err);
      };
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
    if (hasTimeout) {
      timer = setTimeout(() => {
        const err = new Error(`Scene member timed out after ${timeoutMs}ms.`);
        ctrl.abort(err);
        reject(err);
      }, timeoutMs);
    }
  });

  const task = work(ctrl.signal);
  // Prevent unhandled rejection if a timed-out or aborted member settles later.
  void task.catch(() => undefined);

  try {
    await Promise.race([task, raceLimit]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

function targetOf(action: ScriptAction): StepTarget | undefined {
  switch (action.kind) {
    case 'device_command':
      return { kind: 'endpoint', id: action.payload.endpointId };
    case 'activate_scene':
      return { kind: 'scene', id: action.payload.sceneId };
    case 'call_script':
      return { kind: 'script', id: action.payload.scriptId };
    default:
      return undefined;
  }
}

export class AutomationExecutor {
  constructor(
    private readonly env: AutomationExecutorEnvironment,
    readonly history: ExecutionHistoryRingBuffer = new ExecutionHistoryRingBuffer(),
  ) {}

  private async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (this.env.sleep) {
      return this.env.sleep(ms, signal);
    }
    return defaultSleep(ms, signal);
  }

  async executeScene(scene: HausScene, signal?: AbortSignal): Promise<ExecutionHistoryRecord> {
    const startedAt = this.env.now().toISOString();
    const startTime = Date.now();
    const stepResults = Array.from<StepExecutionResult>({ length: scene.members.length });
    let hasFailure = false;

    if (signal?.aborted) {
      const record: ExecutionHistoryRecord = {
        executionId: `exec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        sourceId: scene.id,
        sourceKind: 'scene',
        startedAt,
        completedAt: this.env.now().toISOString(),
        durationMs: 0,
        status: ExecutionStatus.Cancelled,
        stepResults: [],
      };
      this.history.record(record);
      return record;
    }

    const memberTimeoutMs = this.env.sceneMemberTimeoutMs;
    const memberPromises = scene.members.map(async (member, idx) => {
      const stepStart = Date.now();
      try {
        await raceSceneMember(
          async (memberSignal) => {
            if (memberSignal?.aborted) throw new Error('Scene execution aborted.');

            const handledAtomically = this.env.applySceneMember
              ? await this.env.applySceneMember(
                  member.endpointId,
                  member.targetState,
                  member.transitionSeconds,
                  memberSignal,
                )
              : false;

            if (!handledAtomically) {
              for (const [capability, value] of Object.entries(member.targetState)) {
                if (value === undefined) continue;
                if (memberSignal?.aborted) throw new Error('Scene execution aborted.');
                await this.env.executeDeviceCommand(member.endpointId, capability, 'set', {
                  value,
                  transition: member.transitionSeconds,
                });
              }
            }
          },
          memberTimeoutMs,
          signal,
        );

        stepResults[idx] = {
          stepIndex: idx,
          stepType: StepType.Action,
          target: { kind: 'endpoint', id: member.endpointId },
          status: StepStatus.Completed,
          durationMs: Date.now() - stepStart,
        };
      } catch (err) {
        hasFailure = true;
        stepResults[idx] = {
          stepIndex: idx,
          stepType: StepType.Action,
          target: { kind: 'endpoint', id: member.endpointId },
          status: StepStatus.Failed,
          durationMs: Date.now() - stepStart,
          error: String(err),
        };
      }
    });

    await Promise.allSettled(memberPromises);

    const completedAt = this.env.now().toISOString();
    const durationMs = Date.now() - startTime;
    let status = ExecutionStatus.Completed;

    if (signal?.aborted) {
      status = ExecutionStatus.Cancelled;
    } else if (hasFailure) {
      const allFailed = stepResults.every((r) => r.status === StepStatus.Failed);
      status = allFailed ? ExecutionStatus.Failed : ExecutionStatus.Partial;
    }

    const record: ExecutionHistoryRecord = {
      executionId: `exec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sourceId: scene.id,
      sourceKind: 'scene',
      startedAt,
      completedAt,
      durationMs,
      status,
      stepResults,
    };

    this.history.record(record);
    return record;
  }

  async executeScript(
    script: HausScript,
    signal?: AbortSignal,
    sourceKind: 'script' | 'automation' = 'script',
  ): Promise<ExecutionHistoryRecord> {
    const startedAt = this.env.now().toISOString();
    const startTime = Date.now();
    const stepResults: StepExecutionResult[] = [];
    let overallStatus: ExecutionStatus = ExecutionStatus.Completed;
    let fatalError: string | undefined;

    try {
      await this.runSteps(script.steps, stepResults, signal, (partial) => {
        if (partial && overallStatus === ExecutionStatus.Completed) {
          overallStatus = ExecutionStatus.Partial;
        }
      });
    } catch (err) {
      if (signal?.aborted) {
        overallStatus = ExecutionStatus.Cancelled;
      } else {
        overallStatus = ExecutionStatus.Failed;
        fatalError = String(err);
      }
    }

    const completedAt = this.env.now().toISOString();
    const durationMs = Date.now() - startTime;

    const record: ExecutionHistoryRecord = {
      executionId: `exec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sourceId: script.id,
      sourceKind,
      startedAt,
      completedAt,
      durationMs,
      status: overallStatus,
      stepResults,
      error: fatalError,
    };

    this.history.record(record);
    return record;
  }

  private async runSteps(
    steps: readonly ScriptStep[],
    results: StepExecutionResult[],
    signal?: AbortSignal,
    onPartial?: (partial: boolean) => void,
  ): Promise<void> {
    for (let idx = 0; idx < steps.length; idx++) {
      if (signal?.aborted) throw new Error('Execution was cancelled.');
      const step = steps[idx];
      if (!step) continue;

      const stepStart = Date.now();

      switch (step.type) {
        case 'action': {
          const target = targetOf(step.action);
          try {
            const inner = await this.runActionWithTimeout(step, signal);
            // The scene or script went on without what failed in it, and so does this one.
            const whole = inner !== ExecutionStatus.Failed && inner !== ExecutionStatus.Partial;
            if (!whole) onPartial?.(true);
            results.push({
              stepIndex: results.length,
              stepType: StepType.Action,
              ...(target ? { target } : {}),
              status: whole ? StepStatus.Completed : StepStatus.Failed,
              durationMs: Date.now() - stepStart,
              ...(whole ? {} : { error: `${target?.kind ?? 'action'}_${inner}` }),
            });
          } catch (err) {
            results.push({
              stepIndex: results.length,
              stepType: StepType.Action,
              ...(target ? { target } : {}),
              status: StepStatus.Failed,
              durationMs: Date.now() - stepStart,
              error: String(err),
            });

            if (step.continueOnError) {
              onPartial?.(true);
            } else {
              throw err;
            }
          }
          break;
        }
        case 'condition': {
          const satisfied = evaluateCondition(step.condition, this.env);
          results.push({
            stepIndex: results.length,
            stepType: StepType.Condition,
            status: satisfied ? StepStatus.Completed : StepStatus.Skipped,
            durationMs: Date.now() - stepStart,
          });
          if (!satisfied) {
            // Condition not met, graceful completion of current branch
            return;
          }
          break;
        }
        case 'delay': {
          await this.sleep(step.durationMs, signal);
          results.push({
            stepIndex: results.length,
            stepType: StepType.Delay,
            status: StepStatus.Completed,
            durationMs: Date.now() - stepStart,
          });
          break;
        }
        case 'sequence': {
          await this.runSteps(step.steps, results, signal, onPartial);
          break;
        }
        case 'parallel': {
          const branchPromises = step.steps.map((subStep) =>
            this.runSteps([subStep], results, signal, onPartial),
          );
          const branches = await Promise.allSettled(branchPromises);
          // One branch does not stop the others, and a run that lost one is not a whole one.
          if (branches.some(({ status }) => status === 'rejected')) onPartial?.(true);
          break;
        }
        case 'repeat': {
          const maxIterations = Math.min(step.count ?? 100, 1000);
          for (let iter = 0; iter < maxIterations; iter++) {
            if (signal?.aborted) throw new Error('Execution was cancelled.');
            if (step.whileCondition && !evaluateCondition(step.whileCondition, this.env)) {
              break;
            }
            await this.runSteps(step.steps, results, signal, onPartial);
          }
          break;
        }
        case 'choose': {
          let chosen = false;
          for (const branch of step.branches) {
            const allMet = branch.conditions.every((c) => evaluateCondition(c, this.env));
            if (allMet) {
              chosen = true;
              await this.runSteps(branch.steps, results, signal, onPartial);
              break;
            }
          }
          if (!chosen && step.defaultSteps) {
            await this.runSteps(step.defaultSteps, results, signal, onPartial);
          }
          break;
        }
      }
    }
  }

  private async runActionWithTimeout(
    step: ActionStep,
    signal?: AbortSignal,
  ): Promise<ExecutionStatus | void> {
    if (!step.timeoutMs || step.timeoutMs <= 0) {
      return this.dispatchAction(step.action, signal);
    }

    const timeoutCtrl = new AbortController();
    const timeoutTimer = setTimeout(() => {
      timeoutCtrl.abort(new Error(`Action timed out after ${step.timeoutMs}ms.`));
    }, step.timeoutMs);

    const onParentAbort = () => timeoutCtrl.abort(new Error('Execution was aborted.'));
    signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      return await this.dispatchAction(step.action, timeoutCtrl.signal);
    } finally {
      clearTimeout(timeoutTimer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  private async dispatchAction(
    action: ScriptAction,
    signal?: AbortSignal,
  ): Promise<ExecutionStatus | void> {
    if (signal?.aborted) throw new Error('Action was aborted.');

    switch (action.kind) {
      case 'device_command':
        return this.env.executeDeviceCommand(
          action.payload.endpointId,
          action.payload.capability,
          action.payload.command,
          action.payload.parameters,
        );
      case 'activate_scene':
        return this.env.activateScene(action.payload.sceneId, signal);
      case 'call_script':
        return this.env.callScript(action.payload.scriptId, action.payload.parameters, signal);
      case 'send_notification':
        return this.env.sendNotification(action.payload);
      case 'custom':
        // Custom action types delegated or handled by extended environments
        return;
    }
  }
}

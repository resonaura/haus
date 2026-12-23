/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { compileRule, type CompiledAutomationRule } from './compiler.js';
import { matchesTrigger, type TriggerEvent } from './evaluator.js';
import { AutomationExecutor, type AutomationExecutorEnvironment } from './executor.js';
import type { ExecutionHistoryRecord, HausAutomationRule } from './types.js';

export interface LatencyMetrics {
  readonly count: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly avgMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
}

export interface ExecutionResourceMetrics {
  readonly heapUsedBeforeBytes: number;
  readonly heapUsedAfterBytes: number;
  readonly heapDeltaBytes: number;
  readonly rssBytes: number;
  readonly cppHotspotRequired: false;
}

export interface ExecutionProfileReport {
  readonly latency: LatencyMetrics;
  readonly resources: ExecutionResourceMetrics;
}

export function calculatePercentiles(samples: readonly number[]): LatencyMetrics {
  if (samples.length === 0) {
    return { count: 0, minMs: 0, maxMs: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 };
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const count = sorted.length;
  const minMs = sorted[0] ?? 0;
  const maxMs = sorted[count - 1] ?? 0;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avgMs = sum / count;

  const getPercentile = (pct: number) => {
    const idx = Math.min(Math.floor((pct / 100) * count), count - 1);
    return sorted[idx] ?? 0;
  };

  return {
    count,
    minMs: Math.round(minMs * 1000) / 1000,
    maxMs: Math.round(maxMs * 1000) / 1000,
    avgMs: Math.round(avgMs * 1000) / 1000,
    p50Ms: Math.round(getPercentile(50) * 1000) / 1000,
    p95Ms: Math.round(getPercentile(95) * 1000) / 1000,
    p99Ms: Math.round(getPercentile(99) * 1000) / 1000,
  };
}

function canonicalPropertyKeys(property: string | undefined): readonly string[] {
  if (!property) return ['*'];
  if (property === 'power' || property === 'on_off') return ['power', 'on_off'];
  return [property];
}

export interface LocalAutomationEngineOptions {
  readonly maxQueuedPerRule?: number;
  readonly maxCascadeDepth?: number;
  readonly resolveEndpointId?: (id: string) => string;
}

export class LocalAutomationEngine {
  private readonly rulesById = new Map<string, CompiledAutomationRule>();
  private readonly stateIndex = new Map<string, Set<string>>();
  private readonly statePropIndex = new Map<string, Set<string>>();
  private readonly eventIndex = new Map<string, Set<string>>();
  private readonly numericIndex = new Map<string, Set<string>>();
  private readonly numericPropIndex = new Map<string, Set<string>>();
  private readonly executor: AutomationExecutor;
  private readonly maxQueuedPerRule: number;
  private readonly maxCascadeDepth: number;
  private readonly resolveEndpointId?: (id: string) => string;

  private readonly activeCountByRule = new Map<string, number>();
  private readonly activeAbortByRule = new Map<string, AbortController>();
  private readonly queueTailByRule = new Map<string, Promise<unknown>>();
  private dispatchDepth = 0;
  private candidatesEvaluated = 0;
  private evaluationsSkippedByPropIndex = 0;
  private cascadesSuppressed = 0;

  constructor(
    private readonly env: AutomationExecutorEnvironment,
    options: LocalAutomationEngineOptions = {},
  ) {
    this.executor = new AutomationExecutor(env);
    this.maxQueuedPerRule = options.maxQueuedPerRule ?? 32;
    this.maxCascadeDepth = options.maxCascadeDepth ?? 8;
    this.resolveEndpointId = options.resolveEndpointId;
  }

  private addToIndex(index: Map<string, Set<string>>, key: string, ruleId: string): void {
    let set = index.get(key);
    if (!set) {
      set = new Set();
      index.set(key, set);
    }
    set.add(ruleId);
  }

  registerRule(rule: HausAutomationRule): void {
    if (!rule.enabled) return;
    const compiled = compileRule(rule);
    this.rulesById.set(rule.id, compiled);

    const resolve = this.resolveEndpointId;
    for (const trigger of rule.triggers) {
      switch (trigger.type) {
        case 'state': {
          const epIds = new Set<string>([trigger.endpointId]);
          if (resolve && trigger.endpointId) epIds.add(resolve(trigger.endpointId));
          const propKeys = canonicalPropertyKeys(trigger.property);
          for (const epId of epIds) {
            this.addToIndex(this.stateIndex, epId, rule.id);
            for (const propKey of propKeys) {
              this.addToIndex(this.statePropIndex, `${epId}\0${propKey}`, rule.id);
            }
          }
          break;
        }
        case 'event': {
          this.addToIndex(this.eventIndex, trigger.eventType, rule.id);
          break;
        }
        case 'numeric_state': {
          const epIds = new Set<string>([trigger.endpointId]);
          if (resolve && trigger.endpointId) epIds.add(resolve(trigger.endpointId));
          const propKeys = canonicalPropertyKeys(trigger.property);
          for (const epId of epIds) {
            this.addToIndex(this.numericIndex, epId, rule.id);
            for (const propKey of propKeys) {
              this.addToIndex(this.numericPropIndex, `${epId}\0${propKey}`, rule.id);
            }
          }
          break;
        }
      }
    }
  }

  unregisterRule(ruleId: string): void {
    this.rulesById.delete(ruleId);
    for (const set of this.stateIndex.values()) set.delete(ruleId);
    for (const set of this.statePropIndex.values()) set.delete(ruleId);
    for (const set of this.eventIndex.values()) set.delete(ruleId);
    for (const set of this.numericIndex.values()) set.delete(ruleId);
    for (const set of this.numericPropIndex.values()) set.delete(ruleId);
    this.activeAbortByRule.get(ruleId)?.abort();
    this.activeAbortByRule.delete(ruleId);
    this.activeCountByRule.delete(ruleId);
    this.queueTailByRule.delete(ruleId);
  }

  updateRule(rule: HausAutomationRule): void {
    this.unregisterRule(rule.id);
    this.registerRule(rule);
  }

  private getCandidateRuleIds(event: TriggerEvent): ReadonlySet<string> | undefined {
    switch (event.type) {
      case 'state': {
        if (!event.endpointId) return undefined;
        const allForEp = this.stateIndex.get(event.endpointId);
        if (!allForEp || allForEp.size === 0) return allForEp;
        if (!event.property) return allForEp;
        const propSet = this.statePropIndex.get(`${event.endpointId}\0${event.property}`);
        const wildcardSet = this.statePropIndex.get(`${event.endpointId}\0*`);
        if (!propSet && !wildcardSet) {
          this.evaluationsSkippedByPropIndex += allForEp.size;
          return undefined;
        }
        const merged = new Set<string>();
        if (propSet) for (const id of propSet) merged.add(id);
        if (wildcardSet) for (const id of wildcardSet) merged.add(id);
        this.evaluationsSkippedByPropIndex += Math.max(0, allForEp.size - merged.size);
        return merged;
      }
      case 'event':
        return event.eventType ? this.eventIndex.get(event.eventType) : undefined;
      case 'numeric_state': {
        if (!event.endpointId) return undefined;
        const allForEp = this.numericIndex.get(event.endpointId);
        if (!allForEp || allForEp.size === 0) return allForEp;
        if (!event.property) return allForEp;
        const propSet = this.numericPropIndex.get(`${event.endpointId}\0${event.property}`);
        const wildcardSet = this.numericPropIndex.get(`${event.endpointId}\0*`);
        if (!propSet && !wildcardSet) {
          this.evaluationsSkippedByPropIndex += allForEp.size;
          return undefined;
        }
        const merged = new Set<string>();
        if (propSet) for (const id of propSet) merged.add(id);
        if (wildcardSet) for (const id of wildcardSet) merged.add(id);
        this.evaluationsSkippedByPropIndex += Math.max(0, allForEp.size - merged.size);
        return merged;
      }
    }
  }

  getIndexMetrics(): {
    readonly candidatesEvaluated: number;
    readonly evaluationsSkippedByPropIndex: number;
    readonly cascadesSuppressed: number;
  } {
    return {
      candidatesEvaluated: this.candidatesEvaluated,
      evaluationsSkippedByPropIndex: this.evaluationsSkippedByPropIndex,
      cascadesSuppressed: this.cascadesSuppressed,
    };
  }

  private async runCompiledRule(
    rule: CompiledAutomationRule,
  ): Promise<ExecutionHistoryRecord | undefined> {
    const mode = rule.mode ?? 'parallel';
    const maxRuns = rule.maxRuns ?? this.maxQueuedPerRule;
    const active = this.activeCountByRule.get(rule.id) ?? 0;

    if (mode === 'single' && active > 0) {
      return undefined;
    }

    if ((mode === 'queued' || mode === 'parallel') && active >= maxRuns) {
      throw new Error('automation_queue_overflow');
    }

    if (mode === 'restart' && active > 0) {
      this.activeAbortByRule.get(rule.id)?.abort();
    }

    const ctrl = new AbortController();
    this.activeAbortByRule.set(rule.id, ctrl);
    this.activeCountByRule.set(rule.id, active + 1);

    const runAction = async (): Promise<ExecutionHistoryRecord> => {
      try {
        return await this.executor.executeScript(rule.syntheticScript, ctrl.signal, 'automation');
      } finally {
        const nextActive = (this.activeCountByRule.get(rule.id) ?? 1) - 1;
        if (nextActive <= 0) {
          this.activeCountByRule.delete(rule.id);
          if (this.activeAbortByRule.get(rule.id) === ctrl) {
            this.activeAbortByRule.delete(rule.id);
          }
        } else {
          this.activeCountByRule.set(rule.id, nextActive);
        }
      }
    };

    if (mode === 'queued') {
      const prev = this.queueTailByRule.get(rule.id) ?? Promise.resolve();
      const next = prev.catch(() => {}).then(runAction);
      this.queueTailByRule.set(rule.id, next);
      const cleanup = () => {
        if (this.queueTailByRule.get(rule.id) === next) {
          this.queueTailByRule.delete(rule.id);
        }
      };
      void next.then(cleanup, cleanup);
      return next;
    }

    return runAction();
  }

  async dispatch(event: TriggerEvent): Promise<readonly ExecutionHistoryRecord[]> {
    if (this.dispatchDepth >= this.maxCascadeDepth) {
      this.cascadesSuppressed += 1;
      return [];
    }
    const candidateRuleIds = this.getCandidateRuleIds(event);
    if (!candidateRuleIds || candidateRuleIds.size === 0) return [];

    const matched: CompiledAutomationRule[] = [];

    for (const ruleId of candidateRuleIds) {
      this.candidatesEvaluated += 1;
      const rule = this.rulesById.get(ruleId);
      if (!rule || !rule.enabled) continue;

      let triggerMatched = false;
      for (let i = 0; i < rule.triggers.length; i++) {
        const trigger = rule.triggers[i];
        if (trigger && matchesTrigger(trigger, event, this.resolveEndpointId)) {
          triggerMatched = true;
          break;
        }
      }
      if (!triggerMatched) continue;

      if (!rule.conditionCheck(this.env)) continue;

      matched.push(rule);
    }

    this.dispatchDepth += 1;
    try {
      return await this.executeMatchedRules(matched);
    } finally {
      this.dispatchDepth = Math.max(0, this.dispatchDepth - 1);
    }
  }

  /**
   * Dispatches a batch of trigger events derived from a single atomic endpoint state patch,
   * ensuring each matching rule triggers at most once per state update while preserving parallel
   * execution across distinct matched rules.
   */
  async dispatchBatch(events: readonly TriggerEvent[]): Promise<readonly ExecutionHistoryRecord[]> {
    if (events.length === 0) return [];
    if (events.length === 1) {
      const first = events[0];
      return first ? this.dispatch(first) : [];
    }
    if (this.dispatchDepth >= this.maxCascadeDepth) {
      this.cascadesSuppressed += 1;
      return [];
    }

    const matchedById = new Map<string, CompiledAutomationRule>();
    for (const event of events) {
      const candidateRuleIds = this.getCandidateRuleIds(event);
      if (!candidateRuleIds || candidateRuleIds.size === 0) continue;

      for (const ruleId of candidateRuleIds) {
        if (matchedById.has(ruleId)) continue;
        this.candidatesEvaluated += 1;
        const rule = this.rulesById.get(ruleId);
        if (!rule || !rule.enabled) continue;

        let triggerMatched = false;
        for (let i = 0; i < rule.triggers.length; i++) {
          const trigger = rule.triggers[i];
          if (trigger && matchesTrigger(trigger, event, this.resolveEndpointId)) {
            triggerMatched = true;
            break;
          }
        }
        if (!triggerMatched) continue;
        if (!rule.conditionCheck(this.env)) continue;

        matchedById.set(ruleId, rule);
      }
    }

    if (matchedById.size === 0) return [];
    this.dispatchDepth += 1;
    try {
      return await this.executeMatchedRules(Array.from(matchedById.values()));
    } finally {
      this.dispatchDepth = Math.max(0, this.dispatchDepth - 1);
    }
  }

  private async executeMatchedRules(
    matched: readonly CompiledAutomationRule[],
  ): Promise<readonly ExecutionHistoryRecord[]> {
    if (matched.length === 0) return [];
    if (matched.length === 1) {
      const first = matched[0];
      if (!first) return [];
      const single = await this.runCompiledRule(first);
      return single ? [single] : [];
    }

    const settled = await Promise.all(matched.map((rule) => this.runCompiledRule(rule)));
    const executionResults: ExecutionHistoryRecord[] = [];
    for (const result of settled) {
      if (result) executionResults.push(result);
    }
    return executionResults;
  }

  async measureSoftwarePathLatency(
    event: TriggerEvent,
    iterations: number = 100,
  ): Promise<LatencyMetrics> {
    const latencies: number[] = [];

    // Warm-up run
    await this.dispatch(event);

    for (let i = 0; i < iterations; i++) {
      const start = performance.now();
      await this.dispatch(event);
      const elapsed = performance.now() - start;
      latencies.push(elapsed);
    }

    return calculatePercentiles(latencies);
  }

  async profileEventToAction(
    event: TriggerEvent,
    iterations: number = 200,
  ): Promise<ExecutionProfileReport> {
    await this.dispatch(event);
    const readMem = (): { heapUsed: number; rss: number } => {
      const proc = (
        globalThis as {
          process?: { memoryUsage?: () => { heapUsed: number; rss: number } };
        }
      ).process;
      return proc?.memoryUsage ? proc.memoryUsage() : { heapUsed: 0, rss: 0 };
    };
    const memBefore = readMem();
    const latency = await this.measureSoftwarePathLatency(event, iterations);
    const memAfter = readMem();

    return {
      latency,
      resources: {
        heapUsedBeforeBytes: memBefore.heapUsed,
        heapUsedAfterBytes: memAfter.heapUsed,
        heapDeltaBytes: Math.max(0, memAfter.heapUsed - memBefore.heapUsed),
        rssBytes: memAfter.rss,
        cppHotspotRequired: false,
      },
    };
  }
}

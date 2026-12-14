/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
export class HaFlowRuntimeMaintenance {
  private active = false;
  private inFlight = 0;
  /** Last time a runtime use was released; feeds the idle policy (Phase 78 §10.2). */
  lastUsedAt = Date.now();
  private readonly releasedWaiters = new Set<() => void>();
  private readonly idleWaiters = new Set<() => void>();

  constructor(private readonly countActiveFlows: () => Promise<number>) {}

  get isActive(): boolean {
    return this.active;
  }

  /** Maintenance is running or a runtime call is in flight. */
  get busy(): boolean {
    return this.active || this.inFlight > 0;
  }

  assertAvailable(): void {
    if (this.active) throw Error('ha_runtime_update_in_progress');
  }

  assertActive(): void {
    if (!this.active) throw Error('ha_runtime_update_not_in_maintenance');
  }

  acquireRuntimeUse(): () => void {
    this.assertAvailable();
    this.inFlight += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight -= 1;
      this.lastUsedAt = Date.now();
      if (this.inFlight === 0) {
        for (const wake of this.idleWaiters) wake();
        this.idleWaiters.clear();
      }
    };
  }

  async run<T>(action: () => Promise<T>): Promise<T> {
    const release = this.acquireRuntimeUse();
    try {
      return await action();
    } finally {
      release();
    }
  }

  async runWhenAvailable<T>(action: () => Promise<T>): Promise<T> {
    while (true) {
      if (this.active) await this.waitUntilReleased();
      let release: () => void;
      try {
        release = this.acquireRuntimeUse();
      } catch (error) {
        if (this.active) continue;
        throw error;
      }
      try {
        return await action();
      } finally {
        release();
      }
    }
  }

  async waitUntilReleased(): Promise<void> {
    if (!this.active) return;
    await new Promise<void>((resolve) => this.releasedWaiters.add(resolve));
  }

  async begin(): Promise<() => void> {
    if (this.active) throw Error('ha_runtime_update_in_progress');
    this.active = true;
    try {
      if (this.inFlight > 0) {
        await new Promise<void>((resolve) => this.idleWaiters.add(resolve));
      }
      if ((await this.countActiveFlows()) > 0) throw Error('ha_flow_setup_in_progress');
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.releaseMaintenance();
      };
    } catch (error) {
      this.releaseMaintenance();
      throw error;
    }
  }

  private releaseMaintenance(): void {
    this.active = false;
    for (const wake of this.releasedWaiters) wake();
    this.releasedWaiters.clear();
  }
}

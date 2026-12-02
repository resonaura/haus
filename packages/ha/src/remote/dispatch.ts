/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { keysForSignal, type RemoteLayout } from '@haus/core/remote';
import type { HausAction, Snapshot } from '../types.js';
import { bindingAction, findIrDevices, readIrReception } from './devices.js';

type DispatchSnapshot = Pick<Snapshot, 'devices' | 'entities' | 'states'>;

/** Frames of one key closer together than this belong to a single press-and-hold. */
export const HOLD_WINDOW_MS = 300;

/**
 * Turns new physical-remote receptions into scene/automation actions.
 *
 * - The first snapshot only establishes a baseline, so connecting (or reconnecting) never
 *   replays an old button press.
 * - A reception is identified by `seq` and code, so it fires at most once.
 * - A key fires once per press: while its frames keep arriving within `HOLD_WINDOW_MS` (held
 *   button, or a remote whose repeat frame differs from the first one) the burst continues
 *   without firing again. Each key tracks its own burst, so another remote sharing a code is
 *   unaffected.
 * - Only bindings run; learned IR codes are never re-transmitted, so a press cannot loop.
 */
export class RemoteDispatcher {
  private readonly seen = new Map<string, string>();
  private readonly bursts = new Map<string, number>();
  private primed = false;

  constructor(private readonly now: () => number = Date.now) {}

  /** Forget the baseline, e.g. when the Hub session changes. */
  reset(): void {
    this.seen.clear();
    this.bursts.clear();
    this.primed = false;
  }

  observe(
    snapshot: DispatchSnapshot,
    remotes: Readonly<Record<string, RemoteLayout>> | undefined,
  ): HausAction[] {
    const fresh: { readonly deviceId: string; readonly code: string }[] = [];
    for (const device of findIrDevices(snapshot)) {
      const reception = readIrReception(snapshot.states, device);
      if (!reception) continue;
      const fingerprint = `${reception.seq}:${reception.code}`;
      const previous = this.seen.get(device.deviceId);
      this.seen.set(device.deviceId, fingerprint);
      if (this.primed && previous !== undefined && previous !== fingerprint) {
        fresh.push({ deviceId: device.deviceId, code: reception.code });
      }
    }
    this.primed = true;

    const at = this.now();
    const actions: HausAction[] = [];
    for (const { deviceId, code } of fresh) {
      const unique = new Set<string>();
      for (const remote of Object.values(remotes ?? {})) {
        if (!remote.listen || (remote.deviceId && remote.deviceId !== deviceId)) continue;
        for (const { ref, key } of keysForSignal(remote, code)) {
          const id = `${remote.id}/${ref.itemId}/${ref.direction ?? ''}`;
          const last = this.bursts.get(id);
          this.bursts.set(id, at);
          if (last !== undefined && at - last < HOLD_WINDOW_MS) continue;
          if (!key.binding || unique.has(key.binding.entityId)) continue;
          unique.add(key.binding.entityId);
          actions.push(bindingAction(key.binding));
        }
      }
    }
    return actions;
  }
}

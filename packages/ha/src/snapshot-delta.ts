/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord } from '@haus/core/record';
import type { Snapshot } from './types.js';

export interface HaStateChangedEventInput {
  readonly event_type: string;
  readonly data: Record<string, unknown>;
  readonly context?: { readonly id?: string };
}

export interface HaStateChangedDelta {
  readonly entityId: string;
  readonly entity: Snapshot['states'][number] | null;
  readonly contextId?: string;
}

export function extractHaStateChangedDelta(
  event: HaStateChangedEventInput,
): HaStateChangedDelta | null {
  if (event.event_type !== 'state_changed' || !isRecord(event.data)) return null;
  const contextId =
    isRecord(event.context) && typeof event.context.id === 'string' && event.context.id.length > 0
      ? event.context.id
      : undefined;
  const next = event.data.new_state;
  if (next === null && typeof event.data.entity_id === 'string') {
    return { entityId: event.data.entity_id, entity: null, contextId };
  }
  if (
    !isRecord(next) ||
    typeof next.entity_id !== 'string' ||
    typeof next.state !== 'string' ||
    !isRecord(next.attributes)
  ) {
    return null;
  }
  const entity: Snapshot['states'][number] = {
    entity_id: next.entity_id,
    state: next.state,
    attributes: { ...next.attributes },
    last_changed: typeof next.last_changed === 'string' ? next.last_changed : '',
    last_updated: typeof next.last_updated === 'string' ? next.last_updated : undefined,
  };
  return { entityId: entity.entity_id, entity, contextId };
}

export function applyHaStateDeltaToSnapshot(
  snapshot: Snapshot,
  delta: HaStateChangedDelta,
): Snapshot {
  if (delta.entity === null) {
    return {
      ...snapshot,
      states: snapshot.states.filter((item) => item.entity_id !== delta.entityId),
    };
  }
  const entity = delta.entity;
  const index = snapshot.states.findIndex((item) => item.entity_id === entity.entity_id);
  const states =
    index >= 0
      ? snapshot.states.map((item, i) => (i === index ? entity : item))
      : [...snapshot.states, entity];
  return { ...snapshot, states };
}

export function applyHaStateChangedEvent(
  snapshot: Snapshot,
  data: Record<string, unknown>,
): Snapshot | null {
  const delta = extractHaStateChangedDelta({ event_type: 'state_changed', data });
  return delta ? applyHaStateDeltaToSnapshot(snapshot, delta) : null;
}

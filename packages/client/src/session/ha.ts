/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HaTransport } from '@haus/ha/ha-transport';
import { readHaSnapshot } from '@haus/ha/snapshot';
import type { Snapshot } from '@haus/ha/types';
import type { HomeSource, HomeSourcePorts } from './controller.js';

/** Requests to the Haus helper that runs next to Home Assistant, when it is installed. */
export interface HaHelper {
  request(input: { method: string; path: string; data?: unknown }): Promise<unknown>;
}

export interface HaSourceOptions {
  /** Opens a signed-in socket. Called again after `reset`, never while one is open. */
  readonly open: () => Promise<HaTransport>;
  readonly helper: HaHelper;
  /** Scenes and automations are edited over Home Assistant's REST API. */
  readonly management: (input: unknown) => Promise<unknown>;
  /** The socket went away or came back, or the sign-in no longer holds. */
  readonly onLink: (link: 'connected' | 'lost' | 'auth-required') => void;
}

/** A home on a Home Assistant server that this device talks to itself, without a Haus Hub. */
export const haSource =
  ({ open, helper, management, onLink }: HaSourceOptions) =>
  ({ emit, homeCache }: HomeSourcePorts): HomeSource => {
    let transport: HaTransport | undefined;
    let opening: Promise<HaTransport> | undefined;
    let snapshot: Snapshot | undefined;
    let epoch = 0;
    let stop: (() => void)[] = [];

    const recorded = {
      request: async <T>(message: Parameters<HaTransport['request']>[0]): Promise<T> => {
        const link = await connect();
        const answer = await link.request<T>(message);
        homeCache.record(message.type, answer);
        return answer;
      },
    };

    const follow = (link: HaTransport) => {
      stop = [
        link.watchState((state) =>
          onLink(state === 'connected' || state === 'auth-required' ? state : ('lost' as const)),
        ),
        link.watchObservations?.(({ entityId, value, correlationId }) => {
          const data = { entity_id: entityId, new_state: value };
          homeCache.state(data);
          emit({
            type: 'ha-event',
            event: {
              event_type: 'state_changed',
              data,
              ...(correlationId ? { context: { id: correlationId } } : {}),
            },
          });
        }) ?? (() => undefined),
      ];
    };

    const connect = async (): Promise<HaTransport> => {
      if (transport) return transport;
      const current = epoch;
      opening ??= open().finally(() => {
        opening = undefined;
      });
      const link = await opening;
      if (current !== epoch) {
        link.close();
        throw new Error('offline');
      }
      if (transport !== link) {
        transport = link;
        follow(link);
      }
      return link;
    };

    return {
      async refresh() {
        const current = epoch;
        const next = await readHaSnapshot(recorded);
        if (current === epoch) snapshot = next;
      },
      current: () => snapshot,
      request: (message) => recorded.request({ ...message, type: String(message.type) }),
      management,
      readPreferences: () => helper.request({ method: 'GET', path: '/api/preferences' }),
      writePreferences: (baseRevision, patch) =>
        helper.request({
          method: 'PATCH',
          path: '/api/preferences',
          data: { baseRevision, patch },
        }),
      reset() {
        epoch += 1;
        for (const off of stop) off();
        stop = [];
        transport?.close();
        transport = undefined;
        snapshot = undefined;
      },
    };
  };

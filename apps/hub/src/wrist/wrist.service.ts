/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { ClientSession } from '@haus/core/auth';
import { HomeCache } from '@haus/core/hub';
import { homeMark } from '@haus/core/identity';
import {
  decodeSharedPreferences,
  defaults,
  mergePreferencePatch,
  type Preferences,
} from '@haus/core/preferences';
import { WristSource, type WristOrder, type WristPhase } from '@haus/core/wrist';
import { availableDeviceActions } from '@haus/ha/view/home/actions';
import { wristCommand, wristGlance, type WristHome } from '@haus/ha/view/home/wrist';
import { HubHome, type HubApi } from '@haus/host/hub/home';
import type { FastifyInstance } from 'fastify';
import { HubAuthService } from '../auth/service.js';
import { HUB_AUTH_SERVICE } from '../auth/tokens.js';

/** A watch is looked at for seconds. After this it is read anew. */
const IDLE_MS = 2 * 60_000;
const WATCHES_AT_MOST = 16;

class HubAnswer extends Error {
  constructor(readonly status: number) {
    super(`hub answered ${status}`);
  }
}

interface Wrist {
  readonly source: WristSource;
  readonly refresh: () => Promise<void>;
  used: number;
}

/**
 * The home for watches that are signed in themselves. Each sees and does what its session may:
 * what it asks for goes through the same routes as from any other client, with its own token.
 */
@Injectable()
export class WristService implements OnModuleDestroy {
  private readonly watches = new Map<string, Wrist>();

  constructor(
    private readonly adapter: HttpAdapterHost,
    @Inject(HUB_AUTH_SERVICE) private readonly auth: HubAuthService,
  ) {}

  onModuleDestroy(): void {
    this.watches.clear();
  }

  /** The home as this session sees it now. */
  async of(session: ClientSession, token: string): Promise<WristSource> {
    const now = Date.now();
    const watch = this.watches.get(session.sessionId) ?? this.open(session, token);
    this.watches.delete(session.sessionId);
    for (const [id, { used }] of this.watches)
      if (now - used > IDLE_MS || this.watches.size >= WATCHES_AT_MOST) this.watches.delete(id);
    watch.used = now;
    this.watches.set(session.sessionId, watch);
    await watch.refresh();
    return watch.source;
  }

  private api(token: string): HubApi {
    return async (path, init = {}) => {
      const server: FastifyInstance = this.adapter.httpAdapter.getInstance();
      const answer = await server.inject({
        method: init.method === 'POST' ? 'POST' : init.method === 'PATCH' ? 'PATCH' : 'GET',
        url: path,
        headers: { authorization: `Bearer ${token}` },
        ...(init.body === undefined ? {} : { payload: Object(init.body) }),
      });
      if (answer.statusCode >= 400) throw new HubAnswer(answer.statusCode);
      return answer.payload ? answer.json() : undefined;
    };
  }

  private open(session: ClientSession, token: string): Wrist {
    const name = () => {
      const { homeName, name: hub } = this.auth.getIdentity();
      return homeName || hub || 'Haus';
    };
    const home = new HubHome({
      api: this.api(token),
      client: { id: session.clientId, name: session.clientName },
      sync: {},
      homeCache: new HomeCache({}, () => undefined),
      emit: () => undefined,
      hubName: name,
      // It can change while the watch is on.
      role: () => this.auth.people.current(session.sessionId),
    });
    let preferences: Preferences = defaults;
    const picture = (): WristHome | undefined => {
      const snapshot = home.current();
      return (
        snapshot && {
          snapshot,
          preferences,
          home: homeMark(session.hubId),
          name: name(),
          control: true,
          live: true,
        }
      );
    };
    const source = new WristSource({
      id: randomUUID(),
      picture: () => {
        const now = picture();
        return now && wristGlance(now);
      },
      carryOut: async (order) => {
        const now = picture();
        return now ? this.carryOut(home, now, order) : 'refused';
      },
    });
    return {
      source,
      used: Date.now(),
      refresh: async () => {
        const [, shared] = await Promise.all([home.refresh(), home.readPreferences()]);
        preferences = mergePreferencePatch(defaults, decodeSharedPreferences(shared).value);
      },
    };
  }

  private async carryOut(home: HubHome, now: WristHome, order: WristOrder): Promise<WristPhase> {
    const command = wristCommand(now, order);
    const actions = command
      ? availableDeviceActions(now.snapshot, command.target, command.intent, command.value)
      : [];
    if (!actions.length) return 'refused';
    const answers = await Promise.allSettled(
      actions.map((action) => home.request({ type: 'call_service', ...action })),
    );
    const failures = answers.flatMap((answer) =>
      answer.status === 'rejected' ? [answer.reason] : [],
    );
    if (!failures.length) return 'accepted';
    // A route that says no has done nothing. Anything else may have moved a device.
    const refused = failures.every(
      (reason) =>
        reason instanceof HubAnswer &&
        reason.status >= 400 &&
        reason.status < 500 &&
        reason.status !== 408,
    );
    return refused && failures.length === actions.length ? 'refused' : 'uncertain';
  }
}

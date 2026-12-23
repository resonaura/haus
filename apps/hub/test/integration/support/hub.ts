/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HomeInvitation } from '@haus/core/pairing';
import { vi } from 'vitest';
import type { MobileHubSessionManager } from '../../../../mobile/src/auth/hub-session.js';
import type { MobileHome } from '../../../../mobile/src/home/contract.js';
import { createNestApp } from '../../../src/nest.js';
import type { MqttService } from '../../../src/mqtt/service.js';
import { HAUS_MQTT_SERVICE } from '../../../src/mqtt/tokens.js';
import { Phone } from './phone.js';

export interface Person {
  readonly phone: Phone;
  readonly manager: MobileHubSessionManager;
  readonly home: MobileHome;
}

/** The whole Hub in this process, with a home of its own that is gone after the test. */
export class TestHub {
  private readonly homes: MobileHome[] = [];

  private constructor(
    private readonly directory: string,
    private readonly app: Awaited<ReturnType<typeof createNestApp>>,
    readonly origin: string,
  ) {}

  /** `homeId` tells apart two homes; without one it is the home that every new hub is of. */
  static async open(homeId?: string): Promise<TestHub> {
    const directory = mkdtempSync(join(tmpdir(), 'haus-test-hub-'));
    if (homeId) {
      vi.stubEnv('HAUS_HOME_ID', homeId);
      vi.stubEnv('HAUS_HUB_ID', `hub-of-${homeId}`);
    }
    const app = await createNestApp({
      dataDirectory: directory,
      env: { ...process.env, HAUS_MQTT_PORT: '0', HAUS_MQTT_ALLOW_ANON: 'true' },
    });
    await app.listen(0, '127.0.0.1');
    vi.unstubAllEnvs();
    const address = app.getHttpServer().address();
    const port = typeof address === 'object' && address ? address.port : 0;
    return new TestHub(directory, app, `http://127.0.0.1:${port}`);
  }

  get broker(): number {
    return this.app.get<MqttService>(HAUS_MQTT_SERVICE).broker.port;
  }

  /** Somebody comes in. The first one owns the home, and each other one is let in by `host`. */
  async letIn(host?: Person, phone = new Phone()): Promise<Person> {
    const manager = phone.manager();
    if (host) {
      await manager.pairWithHub(this.origin).catch(() => undefined);
      const { requests } = await this.api<{ requests: { challengeCode: string }[] }>(
        host,
        'auth/pairing-requests',
      );
      await manager.pairWithHub(this.origin, requests[0]?.challengeCode);
    } else await manager.pairWithHub(this.origin);
    return this.start(phone, manager);
  }

  /** Somebody comes in with an invitation that was shown to them. */
  async join(invitation: HomeInvitation, phone = new Phone()): Promise<Person> {
    const manager = phone.manager();
    await manager.join(invitation);
    return this.start(phone, manager);
  }

  private async start(phone: Phone, manager: MobileHubSessionManager): Promise<Person> {
    const home = phone.open(manager);
    this.homes.push(home);
    await home.open();
    home.setActive(true);
    return { phone, manager, home };
  }

  async api<T>(person: Person, path: string, body?: object): Promise<T> {
    const answer = await fetch(`${this.origin}/api/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: `Bearer ${person.manager.bearer()?.token}`,
        'content-type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!answer.ok) throw new Error(`${path}: ${answer.status} ${await answer.text()}`);
    return (await answer.json()) as T;
  }

  async close(): Promise<void> {
    for (const home of this.homes) home.close();
    await this.app.close();
    rmSync(this.directory, { recursive: true, force: true });
  }
}

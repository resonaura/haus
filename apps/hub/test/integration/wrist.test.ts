/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Journey E09: a watch, the phone it belongs to and a real Hub in this process with a lamp on its
 * MQTT broker. The phone runs the client of the app. The watch is the model that the apps for the
 * wrist are tested against. Their screens, the crown and the radio are not part of this.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { homeMark } from '@haus/core/identity';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inviteWatch, WristCompanion } from '../../../../packages/client/src/wrist/index.js';
import type { MobileHubSessionManager } from '../../../mobile/src/auth/hub-session.js';
import type { MobileHome } from '../../../mobile/src/home/contract.js';
import { createNestApp } from '../../src/nest.js';
import type { MqttService } from '../../src/mqtt/service.js';
import { HAUS_MQTT_SERVICE } from '../../src/mqtt/tokens.js';
import { Lamp } from './support/lamp.js';
import { Phone } from './support/phone.js';
import { Watch } from './support/watch.js';

/** `Desk lamp` in the room `Desk`. */
const LAMP = 'lamp';

describe('a watch, its phone and a hub', () => {
  const phone = new Phone();
  const watch = new Watch();
  let directory: string;
  let app: INestApplication;
  let origin: string;
  let lamp: Lamp;
  let home: MobileHome;
  let manager: MobileHubSessionManager;
  let companion: WristCompanion;
  let sources = 0;

  const until = (check: () => void) => vi.waitFor(check, 5_000);

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'haus-wrist-'));
    app = await createNestApp({
      dataDirectory: directory,
      env: { ...process.env, HAUS_MQTT_PORT: '0', HAUS_MQTT_ALLOW_ANON: 'true' },
    });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    lamp = await Lamp.plugIn(app.get<MqttService>(HAUS_MQTT_SERVICE).broker.port);

    manager = phone.manager();
    await manager.pairWithHub(origin);
    home = phone.open(manager);
    await home.open();
    home.setActive(true);
    companion = new WristCompanion(watch.link, () => `phone-${(sources += 1)}`);
  }, 60_000);

  afterAll(async () => {
    companion?.dispose();
    home?.close();
    await lamp?.unplug();
    await app?.close();
    rmSync(directory, { recursive: true, force: true });
  }, 60_000);

  it('gets a picture from the phone, and nothing that lets it into the hub', async () => {
    await watch.wake();
    expect(watch.state.glance).toBeUndefined();
    companion.setHome({
      home: home.home,
      name: () => home.name,
      mark: homeMark(manager.getSession()?.hubId ?? ''),
    });
    await until(() => expect(watch.view(LAMP)).toMatchObject({ on: false, ready: true }));
    expect(watch.state.glance?.tiles).toMatchObject([{ name: LAMP, room: 'Desk', icon: 'light' }]);
    const { token } = manager.bearer() ?? { token: 'none' };
    const seen = JSON.stringify(watch.state);
    for (const secret of [token, origin, manager.getSession()?.sessionId ?? 'none'])
      expect(seen).not.toContain(secret);
  });

  it('switches a favorite, and says so when the lamp does', async () => {
    home.home.setFavorite(watch.tile(LAMP), true);
    await until(() => expect(watch.state.glance?.favorites).toEqual([watch.tile(LAMP)]));
    lamp.heard.length = 0;
    const tapped = watch.tap(LAMP);
    expect(watch.view(LAMP)).toMatchObject({ on: true, note: 'sending', ready: false });
    await tapped;
    expect(['sent', 'done']).toContain(watch.view(LAMP)?.note);
    await until(() => expect(watch.view(LAMP)).toMatchObject({ on: true, note: 'done' }));
    expect(lamp.heard).toEqual(['ON']);
    expect(home.home.commands.getSnapshot().at(-1)?.phase).toBe('confirmed');
  });

  it('loses the phone before the answer, asks when it is back, and switches nothing twice', async () => {
    lamp.heard.length = 0;
    watch.loseAnswer = true;
    await watch.tap(LAMP);
    expect(watch.view(LAMP)?.note).toBe('sending');
    await watch.walk(false);
    expect(watch.state.route).toBe('none');
    // A tap without a phone is refused now, and does not wait for one.
    await watch.tap(LAMP);
    expect(watch.state.orders).toHaveLength(1);
    await until(() => expect(lamp.heard).toEqual(['OFF']));
    await watch.walk(true);
    await until(() => expect(watch.view(LAMP)).toMatchObject({ on: false }));
    expect(['sent', 'done']).toContain(watch.view(LAMP)?.note);
    expect(lamp.heard).toEqual(['OFF']);
  });

  it('refuses at once while the phone itself does not reach the hub', async () => {
    watch.happen({ type: 'tick', at: Date.now() + 60_000 });
    phone.loseNetwork();
    await until(() => expect(home.home.connected).toBe(false));
    await until(() => expect(watch.state.glance?.live).toBe(false));
    lamp.heard.length = 0;
    await watch.tap(LAMP);
    expect(watch.view(LAMP)?.note).toBe('offline');
    expect(lamp.heard).toEqual([]);
    phone.reachable = true;
    await until(() => expect(home.home.connected).toBe(true));
    await until(() => expect(watch.state.glance?.live).toBe(true));
  }, 20_000);

  it('goes on alone with a session of its own, as a member and not as the phone', async () => {
    const invitation = await inviteWatch({
      api: async (path, init) => {
        const answer = await phone.fetch(`${origin}${path}`, {
          method: init?.method ?? 'GET',
          headers: {
            authorization: `Bearer ${manager.bearer()?.token}`,
            'content-type': 'application/json',
          },
          ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        });
        return answer.json();
      },
      hubUrl: origin,
      role: manager.getSession()?.clientRole,
      watch: { id: 'watch-1', name: 'Watch' },
      askCode: async () => undefined,
    });
    if (!invitation) throw new Error('no invitation');
    expect(invitation.grant.clientRole).toBe('member');
    await watch.accept(invitation);
    await expect(watch.accept(invitation)).rejects.toThrow('invalid_pairing_grant');

    await watch.walk(false);
    expect(watch.state.route).toBe('hub');
    expect(watch.view(LAMP)).toMatchObject({ on: false, ready: true });
    expect(watch.state.glance?.favorites).toEqual([watch.tile(LAMP)]);
    lamp.heard.length = 0;
    await watch.tap(LAMP);
    expect(watch.view(LAMP)?.note).toBe('sent');
    await until(() => expect(lamp.heard).toEqual(['ON']));
    await vi.waitFor(async () => {
      await watch.wake();
      expect(watch.view(LAMP)).toMatchObject({ on: true, note: 'done' });
    }, 5_000);
  }, 20_000);

  it('carries out one order once on the hub too, and refuses one for another home', async () => {
    const token = Reflect.get(watch, 'token');
    const post = async (order: object) => {
      const answer = await fetch(`${origin}/api/wrist/orders`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(order),
      });
      return { status: answer.status, body: await answer.json() };
    };
    const order = {
      schema: 1,
      id: 'twice',
      home: watch.state.glance?.home,
      tile: watch.tile(LAMP),
      act: 'toggle',
      want: 'off',
      waits: 5_000,
    };
    lamp.heard.length = 0;
    const answers = [await post(order), await post(order)];
    expect(answers.map(({ body }) => body)).toEqual([
      { id: 'twice', phase: 'accepted' },
      { id: 'twice', phase: 'accepted' },
    ]);
    await until(() => expect(lamp.heard).toEqual(['OFF']));
    expect((await post({ ...order, id: 'far', home: 'q0' })).body).toMatchObject({
      reason: 'other_home',
    });
    expect((await post({ ...order, waits: 86_400_000 })).status).toBe(400);
    expect(lamp.heard).toEqual(['OFF']);
  });

  it('keeps nothing of the home after it is thrown out, or after the phone signs out', async () => {
    const sessions = await fetch(`${origin}/api/wrist`);
    expect(sessions.status).toBe(401);
    const { HUB_AUTH_SERVICE } = await import('../../src/auth/tokens.js');
    await app.get<{ revokeClient(id: string): Promise<number> }>(HUB_AUTH_SERVICE).revokeClient(
      'watch-1',
    );
    await watch.wake();
    expect(watch.state.glance).toBeUndefined();

    await watch.walk(true);
    await until(() => expect(watch.view(LAMP)).toBeDefined());
    companion.setHome(undefined);
    expect(watch.state.glance).toBeUndefined();
  });
});

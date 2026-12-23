/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * E01: the router gives the address of a hub to another one. The phone does not take the stranger
 * for its home, tells it nothing, and finds its own hub at the address where it is now.
 */
import { createServer, connect, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MobileHome } from '../../../mobile/src/home/contract.js';
import { TestHub } from './support/hub.js';
import { Phone } from './support/phone.js';

/** An address of the network, which leads to whoever has it at the moment. */
class Address {
  private readonly sockets = new Set<Socket>();
  private constructor(
    private readonly server: Server,
    readonly origin: string,
  ) {}
  heard = '';
  holder?: string;

  static async open(): Promise<Address> {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const at = server.address();
    const address = new Address(
      server,
      `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`,
    );
    server.on('connection', (socket) => address.lead(socket));
    return address;
  }

  private lead(socket: Socket) {
    this.sockets.add(socket);
    socket.on('error', () => socket.destroy());
    if (!this.holder) return void socket.destroy();
    const { hostname, port } = new URL(this.holder);
    const hub = connect(Number(port), hostname);
    hub.on('error', () => socket.destroy());
    socket.on('close', () => hub.destroy());
    hub.on('close', () => socket.destroy());
    socket.on('data', (data) => (this.heard += data.toString('latin1')));
    socket.pipe(hub).pipe(socket);
  }

  async give(origin?: string) {
    this.holder = origin;
    this.heard = '';
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    // The phone hears that its connections are gone, as it does long before an address moves.
    await new Promise((done) => setTimeout(done, 100));
  }

  async close() {
    await this.give();
    await new Promise((done) => this.server.close(done));
  }
}

describe('a hub that moved', () => {
  const phone = new Phone();
  let mine: TestHub;
  let stranger: TestHub;
  let before: Address;
  let after: Address;
  let home: MobileHome | undefined;

  beforeAll(async () => {
    mine = await TestHub.open('mine');
    stranger = await TestHub.open('other');
    [before, after] = await Promise.all([Address.open(), Address.open()]);
    await stranger.letIn();
    await before.give(mine.origin);
    await phone.manager().pairWithHub(before.origin, undefined, [after.origin]);
  }, 60_000);

  afterAll(async () => {
    home?.close();
    await Promise.all([before?.close(), after?.close(), mine?.close(), stranger?.close()]);
  }, 60_000);

  it('does not take another hub for its home, and keeps its session', async () => {
    const { credentials } = phone;
    await before.give(stranger.origin);
    const manager = phone.manager();
    expect(await manager.resume()).toBeNull();
    expect(manager.status).toBe('disconnected');
    expect(phone.credentials).toEqual(credentials);
    expect(before.heard).toContain('/api/auth/identity');
    expect(before.heard).not.toContain(credentials?.sessionToken);
  }, 30_000);

  it('finds its hub at the new address, and stays there', async () => {
    await after.give(mine.origin);
    const manager = phone.manager();
    expect(await manager.resume()).toMatchObject({ homeId: phone.credentials?.homeId });
    expect(phone.credentials?.hubUrl).toBe(after.origin);
    home = phone.open(manager);
    await home.open();
    home.setActive(true);
    await vi.waitFor(() => expect(home?.home.connected).toBe(true), 5000);
  }, 30_000);
});

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  EMPTY_WRIST,
  reduceWrist,
  unanswered,
  viewWrist,
  type WristAnswer,
  type WristEvent,
  type WristReceipt,
  type WristState,
  type WristTileView,
} from '@haus/core/wrist';
import type { WristInvitation, WristLink } from '../../../../../packages/client/src/wrist/index.js';

type Ask = (request: unknown) => Promise<WristAnswer>;

/**
 * A watch without a screen: the model that the apps for the wrist are tested against, over the
 * same two ways. Only the radio between phone and watch is a stand-in.
 */
export class Watch {
  state: WristState = EMPTY_WRIST;
  /** The next answer over the radio is lost, after the phone has worked on it. */
  loseAnswer = false;
  private phone?: Ask;
  private near = true;
  private token = '';
  private hub = '';
  private taps = 0;

  /** The side of the radio that the phone holds. */
  readonly link: WristLink = {
    push: (glance) => {
      if (!this.near) return;
      const at = Date.now();
      this.happen(glance ? { type: 'glance', glance, at } : { type: 'gone', at });
    },
    onRequest: (answer) => {
      this.phone = (request) => answer(request, 0);
      return () => (this.phone = undefined);
    },
  };

  happen(event: WristEvent): void {
    this.state = reduceWrist(this.state, event);
  }

  view(name: string): WristTileView | undefined {
    const id = this.tile(name);
    return viewWrist(this.state, Date.now()).tiles.find((tile) => tile.id === id);
  }

  tile(name: string): string {
    return this.state.glance?.tiles.find((tile) => tile.name === name)?.id ?? '';
  }

  /** The phone comes near or goes away. Without it the watch uses its own session, if it has one. */
  async walk(near: boolean): Promise<void> {
    this.near = near;
    await this.wake();
  }

  /** What the app does when it opens: finds a way, reads the home, asks about what it sent. */
  async wake(): Promise<void> {
    const route = this.near ? 'phone' : this.token ? 'hub' : 'none';
    this.happen({ type: 'route', route, at: Date.now() });
    if (route === 'none') return;
    this.take(await this.ask({ ask: 'glance' }));
    for (const id of unanswered(this.state)) this.take(await this.ask({ ask: 'about', id }));
  }

  /** A tap, or a turn that ended at a value. */
  async tap(name: string, more: { value?: number; asked?: true } = {}): Promise<void> {
    this.taps += 1;
    const id = `tap-${this.taps}`;
    this.happen({ type: 'order', id, tile: this.tile(name), ...more, at: Date.now() });
    const sent = this.state.orders.find(({ order, phase }) => order.id === id && phase === 'sent');
    if (sent) this.take(await this.ask({ ask: 'order', order: sent.order }).catch(() => ({})));
  }

  /** Uses the grant that the phone handed over. Everything after goes with its own session. */
  async accept(invitation: WristInvitation): Promise<void> {
    this.hub = invitation.hubUrl;
    const answer = await fetch(`${this.hub}/api/auth/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant: invitation.grant }),
    });
    if (!answer.ok) throw new Error(await answer.text());
    const { credentials } = (await answer.json()) as {
      credentials: { readonly sessionToken: string };
    };
    this.token = credentials.sessionToken;
  }

  private take({ glance, receipt, gone }: WristAnswer): void {
    const at = Date.now();
    if (gone) this.happen({ type: 'gone', at });
    if (glance) this.happen({ type: 'glance', glance, at });
    if (receipt) this.happen({ type: 'receipt', receipt, at });
  }

  private async ask(request: {
    readonly ask: 'glance' | 'order' | 'about';
    readonly order?: unknown;
    readonly id?: string;
  }): Promise<WristAnswer> {
    if (!this.near) return this.askHub(request);
    // JSON is all that the radio carries.
    const answer = await this.phone?.(JSON.parse(JSON.stringify(request)));
    if (this.loseAnswer) {
      this.loseAnswer = false;
      throw new Error('out of reach');
    }
    return answer ? (JSON.parse(JSON.stringify(answer)) as WristAnswer) : {};
  }

  private async askHub(request: {
    readonly ask: string;
    readonly order?: unknown;
    readonly id?: string;
  }): Promise<WristAnswer> {
    const call = async (path: string, body?: unknown): Promise<unknown> => {
      const answer = await fetch(`${this.hub}/api/wrist${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (answer.status === 401) return undefined;
      return answer.json();
    };
    const said =
      request.ask === 'glance'
        ? await call('')
        : request.ask === 'order'
          ? await call('/orders', request.order)
          : await call(`/orders/${request.id}`);
    // The session was taken away: nothing of the home may stay.
    if (said === undefined) return { gone: true };
    return request.ask === 'glance'
      ? { glance: said as WristAnswer['glance'] }
      : { receipt: said as WristReceipt };
  }
}

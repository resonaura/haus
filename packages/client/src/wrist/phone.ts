/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ClientRole } from '@haus/core/pairing';
import type { WristPort, WristPortState, WristWatch } from '@haus/core/wrist';
import { WristCompanion, type WristLink, type WristOpenHome } from './companion.js';
import { WristInviter, type WristInvitation, type WristInviteApi } from './invite.js';

/** The radio to the watch, and what the phone knows about it. */
export interface WristRadio extends WristLink {
  readonly watch: () => WristWatch | undefined;
  onWatch(changed: () => void): () => void;
  /** Hands an invitation over. The watch says whether the hub let it in. */
  invite(invitation: WristInvitation): Promise<boolean>;
}

export interface WristPhoneHome extends WristOpenHome {
  /** How the hub is asked to let a watch in. A hub in firmware has no route for watches. */
  readonly door?: {
    readonly api: WristInviteApi;
    readonly url: () => string;
    readonly role: () => ClientRole | undefined;
  };
  /** What this phone remembers about its watch and this home. */
  readonly memory: {
    /** The watch that was let in. */
    read(): Promise<string | undefined>;
    write(watch: string): Promise<void>;
  };
}

/** The watch of this phone: serves it, and lets it into the hub by itself when the person asks. */
export class WristPhone implements WristPort {
  private state: WristPortState = { alone: 'impossible' };
  private home?: WristPhoneHome;
  private inviter?: WristInviter;
  private known?: string;
  private readonly companion: WristCompanion;
  private readonly listeners = new Set<() => void>();
  private readonly unwatch: () => void;

  constructor(
    private readonly radio: WristRadio,
    newId: () => string,
  ) {
    this.companion = new WristCompanion(radio, newId);
    this.unwatch = radio.onWatch(() => this.update());
    this.update();
  }

  getSnapshot = (): WristPortState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  setHome(home: WristPhoneHome | undefined): void {
    this.companion.setHome(home);
    if (home && home.home === this.home?.home) return;
    this.home = home;
    this.inviter = undefined;
    this.known = undefined;
    this.update();
    void home?.memory
      .read()
      .then((watch) => {
        if (this.home !== home) return;
        this.known = watch;
        this.update();
      })
      .catch(() => undefined);
  }

  async invite(code?: string): Promise<'done' | 'code'> {
    const { home } = this;
    const { watch } = this.state;
    if (!home?.door || !watch?.app) throw new Error('wrist_unreachable');
    const { door } = home;
    this.inviter ??= new WristInviter(door.api);
    const invitation = await this.inviter.invite({
      hubUrl: door.url(),
      role: door.role(),
      watch,
      code,
    });
    if (!invitation) return 'code';
    this.inviter = undefined;
    if (!(await this.radio.invite(invitation))) throw new Error('wrist_invite_refused');
    await home.memory.write(watch.id);
    if (this.home === home) {
      this.known = watch.id;
      this.update();
    }
    return 'done';
  }

  dispose(): void {
    this.unwatch();
    this.companion.dispose();
    this.listeners.clear();
  }

  private update(): void {
    const watch = this.radio.watch();
    const alone = !this.home?.door ? 'impossible' : watch && this.known === watch.id ? 'yes' : 'no';
    this.state = { ...(watch ? { watch } : {}), alone };
    for (const listener of this.listeners) listener();
  }
}

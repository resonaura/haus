/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { embeddedAddress } from '@haus/core/hub';
import type { HomeInvitation } from '@haus/core/pairing';
import type { MobileHubSessionManager } from '../auth/hub-session.js';
import type { HaSession, MobilePersistence } from '../storage/mobile-persistence.js';
import type { SavedHome, SavedHomes } from '../storage/saved-homes.js';
import type { MobileHome } from './contract.js';
import { isRecord } from '@haus/core/record';
import { forgetHub, type HubIdentity } from './hub.js';

/** What lets this device into a home that was there before it could have more than one. */
const FIRST = 'first';

export interface HomeDoors {
  readonly saved: SavedHomes;
  /** Secrets and caches of one home, apart from those of every other. */
  readonly storageFor: (id: string) => MobilePersistence;
  /** `ended` is called when the hub does not know the session any more. */
  readonly managerFor: (storage: MobilePersistence, ended: () => void) => MobileHubSessionManager;
  readonly openHub: (
    manager: MobileHubSessionManager,
    storage: MobilePersistence,
    name?: string,
  ) => Promise<MobileHome>;
  readonly openHa: (session: HaSession, storage: MobilePersistence) => Promise<MobileHome>;
}

const originOf = (address: string): string | undefined => {
  try {
    return new URL(address).origin;
  } catch {
    return undefined;
  }
};

const seenKey = (id: string) => `haus.seen.v1:${id}`;

/** Leaving a home does not wait for a hub that is away. */
const FAREWELL_MS = 5_000;
async function inTime(work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work.catch(() => undefined),
    new Promise((resolve) => (timer = setTimeout(resolve, FAREWELL_MS))),
  ]);
  clearTimeout(timer);
}

/**
 * The homes a person has let this device into. One is open at a time. The others keep their
 * session, their secrets and what was last seen of them, and none can read what another has.
 */
export class DeviceHomes {
  private readonly managers = new Map<string, MobileHubSessionManager>();
  /** The one that waits for a code. */
  private openId?: string;
  private seen?: HubIdentity;
  private tidied?: Promise<void>;
  /** Told when the open home does not let this device in any more. */
  onEnded: ((name: string) => void) | undefined;
  private pairing?: { readonly id: string; readonly origin?: string };

  constructor(private readonly doors: HomeDoors) {}

  private manager(id: string): MobileHubSessionManager {
    const known = this.managers.get(id);
    if (known) return known;
    const manager = this.doors.managerFor(this.doors.storageFor(id), () => void this.ended(id));
    this.managers.set(id, manager);
    return manager;
  }

  /** Ends what an app that was killed has left behind. Once, before anything else is done. */
  private tidy(): Promise<void> {
    this.tidied ??= (async () => {
      const { coming } = await this.doors.saved.read();
      if (!coming) return;
      const storage = this.doors.storageFor(coming);
      await storage.clearHubSession();
      await storage.clearSession();
      await this.doors.saved.expect();
    })().catch((error: unknown) => {
      this.tidied = undefined;
      throw error;
    });
    return this.tidied;
  }

  /** Under which name this device has seen a home. It outlives the session that gave the name. */
  private async seenAt(id: string): Promise<HubIdentity | undefined> {
    const storage = this.doors.storageFor(id);
    const session = await storage.loadHubSession();
    if (session) return session;
    try {
      const kept = (await storage.openKeyValuePersistence()).getItem(seenKey(id));
      const seen: unknown = JSON.parse((await kept) ?? 'null');
      if (!isRecord(seen)) return undefined;
      const { homeId, hubId, sessionId } = seen;
      return typeof homeId === 'string' &&
        typeof hubId === 'string' &&
        typeof sessionId === 'string'
        ? { homeId, hubId, sessionId }
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** Before anything of the home is kept. A phone without the encrypted store keeps nothing. */
  private async noteSeen(id: string, { homeId, hubId, sessionId }: HubIdentity): Promise<void> {
    const persistence = await this.doors
      .storageFor(id)
      .openKeyValuePersistence()
      .catch(() => undefined);
    await persistence?.setItem(seenKey(id), JSON.stringify({ homeId, hubId, sessionId }));
  }

  private async forgetSeen(id: string, seen: HubIdentity | undefined): Promise<void> {
    if (seen) await forgetHub(await this.doors.storageFor(id).openKeyValuePersistence(), seen);
  }

  async list(): Promise<readonly SavedHome[]> {
    return (await this.doors.saved.read()).homes;
  }

  /** Opens a home that was saved. Without a name, the one that was open last, or the next best. */
  async open(id?: string): Promise<MobileHome | undefined> {
    await this.tidy();
    const { homes, last } = await this.doors.saved.read();
    if (homes.length === 0) return id === undefined ? this.openFirst() : undefined;
    const first = homes.filter((home) => home.id === (id ?? last));
    const order =
      id === undefined ? [...first, ...homes.filter((home) => home.id !== last)] : first;
    for (const entry of order) {
      const home =
        entry.kind === 'haus-hub' ? await this.enterHub(entry) : await this.enterHa(entry);
      if (home) return home;
    }
    return undefined;
  }

  private async enterHa(entry: SavedHome): Promise<MobileHome | undefined> {
    const storage = this.doors.storageFor(entry.id);
    const session = await storage.loadSession();
    if (session) return this.keep(entry, await this.doors.openHa(session, storage));
    await this.drop(entry.id);
    return undefined;
  }

  private async enterHub(entry: SavedHome): Promise<MobileHome | undefined> {
    const storage = this.doors.storageFor(entry.id);
    const manager = this.manager(entry.id);
    const known = await this.seenAt(entry.id);
    await manager.resume();
    // A hub that is away keeps its session: the home opens from memory and waits for it.
    if (manager.bearer() && manager.status !== 'reauth-required')
      return this.keep(entry, await this.doors.openHub(manager, storage, entry.name));
    // Somebody took the right away, and what this device saw of the home goes with it.
    if (!(await storage.loadHubSession())) {
      await this.forgetSeen(entry.id, known);
      await this.drop(entry.id);
    }
    return undefined;
  }

  /** From a version that had one home and no list. */
  private async openFirst(): Promise<MobileHome | undefined> {
    const storage = this.doors.storageFor(FIRST);
    const manager = this.manager(FIRST);
    await manager.resume();
    const entry = { id: FIRST, name: 'Haus' };
    if (manager.bearer() && manager.status !== 'reauth-required')
      return this.keep({ ...entry, kind: 'haus-hub' }, await this.doors.openHub(manager, storage));
    const session = await storage.loadSession();
    return session
      ? this.keep({ ...entry, kind: 'home-assistant' }, await this.doors.openHa(session, storage))
      : undefined;
  }

  /** Where an address belongs: to a home that is known by it, or to a new one. */
  private async placeFor(address: string): Promise<string> {
    const { homes } = await this.doors.saved.read();
    const pinned = embeddedAddress(address);
    const origin = pinned?.origin ?? originOf(address);
    if (this.pairing && this.pairing.origin === origin) return this.pairing.id;
    for (const { id, kind, url } of homes) {
      if (kind !== 'haus-hub') continue;
      // The manager of a known hub refuses another certificate at its address.
      if (originOf(url) === origin) return id;
      const saved = pinned && (await this.doors.storageFor(id).loadHubSession());
      if (saved?.nanoPin === pinned?.pin && saved) return id;
    }
    return homes.length ? this.doors.saved.freeId() : FIRST;
  }

  pair(address: string, code?: string, members?: readonly string[]): Promise<MobileHome> {
    return this.enter(address, (manager) =>
      manager.pairWithHub(address, code?.trim() || undefined, members),
    );
  }

  /** Comes into a home with what somebody of it has shown to this device. */
  join(invitation: HomeInvitation): Promise<MobileHome> {
    return this.enter(invitation.hubUrl, (manager) => manager.join(invitation));
  }

  private async enter(
    address: string,
    letIn: (manager: MobileHubSessionManager) => ReturnType<MobileHubSessionManager['pairWithHub']>,
  ): Promise<MobileHome> {
    await this.tidy();
    const id = await this.placeFor(address);
    if (id !== FIRST) await this.expect(id);
    const origin = embeddedAddress(address)?.origin ?? originOf(address);
    this.pairing = { id, ...(origin ? { origin } : {}) };
    const manager = this.manager(id);
    const { hubName, session } = await letIn(manager);
    this.pairing = undefined;
    // The same home under a new address: one of the two is enough, and the old session ends.
    const fresh = await this.doors.storageFor(id).loadHubSession();
    for (const other of await this.list()) {
      if (other.id === id || other.kind !== 'haus-hub') continue;
      const known = await this.doors.storageFor(other.id).loadHubSession();
      if (known?.homeId !== session.homeId || known.hubId !== session.hubId) continue;
      if (known.nanoPin === fresh?.nanoPin) await this.forget(other.id);
    }
    return this.keep(
      { id, kind: 'haus-hub', name: hubName ?? 'Haus' },
      await this.doors.openHub(manager, this.doors.storageFor(id), hubName),
    );
  }

  cancelPairing(): void {
    if (this.pairing) this.manager(this.pairing.id).cancelPairing();
    this.pairing = undefined;
  }

  /** The secrets of a home come before its name, and an app can be killed between the two. */
  private async expect(id: string): Promise<void> {
    if (!(await this.list()).some((home) => home.id === id)) await this.doors.saved.expect(id);
  }

  async addHa(session: HaSession): Promise<MobileHome> {
    await this.tidy();
    const homes = await this.list();
    const known = homes.find(
      ({ kind, url }) => kind === 'home-assistant' && originOf(url) === originOf(session.url),
    );
    const id = known?.id ?? (homes.length ? await this.doors.saved.freeId() : FIRST);
    if (id !== FIRST) await this.expect(id);
    const storage = this.doors.storageFor(id);
    await storage.saveSession(session);
    return this.keep(
      { id, kind: 'home-assistant', name: 'Home Assistant' },
      await this.doors.openHa(session, storage),
    );
  }

  /** What this device saw of a home goes with the right to see it. */
  private async ended(id: string): Promise<void> {
    // While a home is being opened, whoever opens it finds out by itself.
    if (this.openId !== id) return;
    this.openId = undefined;
    const name = (await this.list()).find((home) => home.id === id)?.name ?? 'The home';
    this.onEnded?.(name);
    await this.forgetSeen(id, this.seen);
    await this.drop(id);
  }

  /** Leaves a home that is not open. The hub is told, when it can be reached in time. */
  async forget(id: string): Promise<void> {
    const entry = (await this.list()).find((home) => home.id === id);
    if (!entry) return;
    const storage = this.doors.storageFor(id);
    if (entry.kind === 'haus-hub') {
      const manager = this.manager(id);
      const known = await this.seenAt(id);
      await inTime(
        (manager.bearer() ? Promise.resolve() : manager.resume()).then(() => manager.logout()),
      );
      await this.forgetSeen(id, known);
      await storage.clearHubSession();
    } else {
      const session = await storage.loadSession();
      if (session) await inTime(this.doors.openHa(session, storage).then((home) => home.signOut()));
      await storage.clearSession();
    }
    await this.drop(id);
  }

  private async drop(id: string): Promise<void> {
    this.managers.delete(id);
    // Without the encrypted store there is nothing in it to forget.
    const persistence = await this.doors
      .storageFor(id)
      .openKeyValuePersistence()
      .catch(() => undefined);
    await persistence?.removeItem(seenKey(id));
    await this.doors.saved.drop(id);
  }

  /** Puts the home on the list, and takes it off when the person leaves it. */
  private async keep(entry: Omit<SavedHome, 'url'>, home: MobileHome): Promise<MobileHome> {
    const { id } = entry;
    if (entry.kind === 'haus-hub') {
      const session = await this.doors.storageFor(id).loadHubSession();
      this.seen = session ?? undefined;
      if (session) await this.noteSeen(id, session);
    }
    this.openId = id;
    const note = () => this.doors.saved.keep({ ...entry, name: home.name, url: home.url });
    await note();
    return {
      ...home,
      id,
      get url() {
        return home.url;
      },
      get name() {
        return home.name;
      },
      open: async () => {
        await home.open();
        // The name of the home is known now, and maybe another address.
        await note();
      },
      close: () => {
        if (this.openId === id) this.openId = undefined;
        home.close();
      },
      signOut: async () => {
        this.openId = undefined;
        await home.signOut();
        await this.drop(id);
      },
    };
  }
}

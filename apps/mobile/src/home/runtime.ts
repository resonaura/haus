/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ClientLiveHomeRuntime, ClientLiveHomeState } from '@haus/client/home';
import type { HomeController } from '@haus/client/session';
import { PhoneSurface, type SurfaceDevice } from '@haus/client/surface';
import { WristPhone, type WristRadio } from '@haus/client/wrist';
import type { LocalPort } from '@haus/core/device';
import { createRandomId } from '@haus/core/identity';
import type { HomeInvitation } from '@haus/core/pairing';
import { defaults, type Preferences } from '@haus/core/preferences';
import type { AlertsTransport, CameraPreviewSnapshot } from '@haus/core/transport';
import type { DeviceIntent, DeviceTarget } from '@haus/ha/view/home/actions';
import type { DiscoveredHomeServer } from '@haus/ui/components';
import { MOBILE_HUB_PAIRING_REQUIRED } from '../auth/hub-session.js';
import type { LocalDiscoveryTask } from '../discovery/local-home-discovery.js';
import type { MobileHome } from './contract.js';
import { describeError } from './errors.js';
import type { DeviceHomes } from './homes.js';

/** Everything that touches the device or the network, so tests can stand in for a phone. */
export interface MobilePlatform {
  /** The homes this device is let into, and coming into one. */
  readonly homes: Pick<
    DeviceHomes,
    'list' | 'open' | 'pair' | 'join' | 'cancelPairing' | 'forget' | 'onEnded'
  >;
  signInToHa(address: string): Promise<MobileHome>;
  discover(explicitHa: boolean): LocalDiscoveryTask;
  readonly localLights?: LocalPort;
  readonly provisionWifi?: ClientLiveHomeRuntime['provisionWifi'];
  /** The way to the watch of this phone. */
  readonly wrist?: WristRadio;
  /** Widgets, shortcuts of the icon and notifications. */
  readonly surface?: SurfaceDevice;
}

const SIGNED_OUT: ClientLiveHomeState = {
  session: null,
  sessionKind: 'haus-hub',
  snapshot: null,
  preferences: defaults,
  preferenceStatus: 'offline',
  servers: [],
  scanning: false,
  busy: true,
  offline: false,
  pairingUrl: null,
  error: null,
};

/** Sign-in, discovery and the open home of the phone and tablet app. */
export class MobileRuntime implements ClientLiveHomeRuntime {
  readonly localLights?: LocalPort;
  readonly provisionWifi?: ClientLiveHomeRuntime['provisionWifi'];
  /** The watch of this phone, with the home that is open. */
  readonly wrist?: WristPhone;
  /** What this phone shows of the open home outside of the app. */
  readonly surface?: PhoneSurface;
  private state = SIGNED_OUT;
  private current?: MobileHome;
  private stopHome?: () => void;
  private discovery?: LocalDiscoveryTask;
  private servers: readonly DiscoveredHomeServer[] = [];
  private active = true;
  private started?: Promise<void>;
  /** The saved homes were read, and are not behind a locked screen. */
  private found = false;
  private disposed = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly platform: MobilePlatform) {
    this.localLights = platform.localLights;
    this.provisionWifi = platform.provisionWifi;
    this.wrist = platform.wrist && new WristPhone(platform.wrist, createRandomId);
    this.surface = platform.surface && new PhoneSurface(platform.surface);
    platform.homes.onEnded = (name) => {
      this.leave()?.close();
      this.update({ error: `${name} does not let this device in any more.` });
      void this.listHomes();
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  getSnapshot = (): ClientLiveHomeState => this.state;

  /** The open home: commands, requests and ports that only exist while one is open. */
  get home(): HomeController | undefined {
    return this.current?.home;
  }

  get registry() {
    return this.home?.registry;
  }
  get alertsTransport(): AlertsTransport | undefined {
    return this.home?.alertsTransport;
  }
  get managementPort() {
    return this.home?.managementPort;
  }
  get helpers() {
    return this.current?.assist;
  }
  readStatistics: ClientLiveHomeRuntime['readStatistics'] = (message) =>
    this.home?.readStatistics(message) ?? Promise.reject(new Error('Connect your home first.'));
  applySceneEntities = async (entities: Record<string, unknown>): Promise<void> => {
    await this.home?.applySceneEntities(entities);
  };
  createCameraViewer: ClientLiveHomeRuntime['createCameraViewer'] = () => ({
    request: ({ path, method, data }) =>
      this.current?.api?.(path, { method, body: data }) ??
      Promise.reject(new Error('Connect your home first.')),
    clear: () => undefined,
  });
  /** The hub's API as the intercom uses it, or nothing in a home without a hub. */
  get request() {
    const api = this.current?.api;
    return (
      api &&
      ((method: 'GET' | 'POST' | 'PATCH', path: string, body?: Record<string, unknown>) =>
        api(path, { method, body }))
    );
  }
  get cameras() {
    return this.current?.cameras;
  }
  report = (error: unknown): void => this.update({ error: describeError(error) });
  readCameraSnapshot = async (id: string): Promise<CameraPreviewSnapshot | null> => {
    const { current } = this;
    if (!current?.home.connected) return null;
    const picture = await current.cameras?.snapshot(id).catch(() => null);
    // Another home may be open by now, and it must not show what was seen in this one.
    return (this.current === current && picture) || null;
  };

  private update(patch: Partial<ClientLiveHomeState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private async perform(work: () => Promise<void>, fallback: string): Promise<void> {
    this.update({ busy: true, error: null });
    try {
      await work();
    } catch (error) {
      this.update({ error: describeError(error, fallback) });
    } finally {
      this.update({ busy: false });
    }
  }

  start(): Promise<void> {
    this.started ??= this.perform(async () => {
      await this.listHomes();
      const saved = await this.platform.homes.open();
      this.found = true;
      if (saved) await this.enter(saved);
      else {
        this.wrist?.setHome(undefined);
        this.surface?.setHome(undefined);
        await this.listHomes();
      }
    }, 'The saved home could not be opened.');
    return this.started;
  }

  private async enter(next: MobileHome): Promise<void> {
    if (this.disposed) return next.close();
    this.stopHome?.();
    this.current?.close();
    this.current = next;
    const { home } = next;
    const follow = () => {
      const { cached: _cached, ...shown } = home.getSnapshot();
      this.update({ capabilities: undefined, ...shown });
    };
    this.stopHome = home.subscribe(follow);
    this.wrist?.setHome(next.wrist && { ...next.wrist, home, name: () => next.name });
    this.surface?.setHome(next.surface && { ...next.surface, home, name: () => next.name });
    this.update({
      session: { url: next.url, name: next.name, ...(next.embedded ? { embedded: true } : {}) },
      sessionKind: next.kind,
      pairingUrl: null,
    });
    follow();
    try {
      await next.open();
      if (this.current === next)
        this.update({ session: { ...this.state.session, url: next.url, name: next.name } });
    } finally {
      // Also after a failure: the live channel keeps trying, and the home opens when it gets through.
      if (this.current === next) {
        next.setActive(this.active);
        await this.listHomes();
      }
    }
  }

  async scan(explicitHa = false): Promise<void> {
    this.discovery?.cancel();
    const task = this.platform.discover(explicitHa);
    this.discovery = task;
    this.servers = [];
    this.update({ scanning: true, servers: [], error: null });
    try {
      const outcome = await task.result;
      if (this.discovery !== task) return;
      this.servers = outcome.servers;
      const place = explicitHa ? 'the Home Assistant address' : 'your Haus Hub address';
      this.update({
        servers: outcome.servers,
        error:
          outcome.status === 'permission-denied'
            ? `Allow local network access in Settings, or enter ${place}.`
            : outcome.status === 'unavailable'
              ? `This build cannot search the network. Enter ${place}.`
              : null,
      });
    } finally {
      if (this.discovery === task) {
        this.discovery = undefined;
        this.update({ scanning: false });
      }
    }
  }

  connect(address: string, code?: string, explicitHa = false): Promise<void> {
    this.discovery?.cancel();
    return this.perform(
      async () => {
        const clean = address.trim();
        if (explicitHa) return this.enter(await this.platform.signInToHa(clean));
        const members = this.servers.find((server) => server.url === clean)?.memberUrls;
        try {
          await this.enter(await this.platform.homes.pair(clean, code, members));
        } catch (error) {
          if (!(error instanceof Error && error.message === MOBILE_HUB_PAIRING_REQUIRED)) {
            // The code belongs to one attempt. A new one starts from the address.
            if (code) this.update({ pairingUrl: null });
            throw error;
          }
          this.update({ pairingUrl: clean });
        }
      },
      explicitHa ? 'Could not sign in to Home Assistant.' : 'Could not connect to the Haus Hub.',
    );
  }

  /** Somebody of a home let this device in. The home that is open stays until the other is there. */
  join = (invitation: HomeInvitation): Promise<void> => {
    this.discovery?.cancel();
    return this.perform(
      async () => this.enter(await this.platform.homes.join(invitation)),
      'This invitation did not work. Ask for a new one.',
    );
  };

  cancelPairing(): void {
    this.platform.homes.cancelPairing();
    this.update({ pairingUrl: null, error: null });
  }

  reconnect(): Promise<void> {
    return this.perform(
      async () => this.current?.reconnect(),
      'The Hub cannot be reached right now.',
    );
  }

  disconnect(): Promise<void> {
    return this.perform(async () => {
      await this.leave()?.signOut();
      // Another home on this device is a better place to be than the way in.
      const next = await this.platform.homes.open();
      if (next) await this.enter(next);
      else await this.listHomes();
    }, 'The saved session could not be removed.');
  }

  /** Shows nothing of the home any more. What is left of it is for the caller to end. */
  private leave(): MobileHome | undefined {
    const { current } = this;
    this.stopHome?.();
    this.stopHome = undefined;
    this.current = undefined;
    this.wrist?.setHome(undefined);
    this.surface?.setHome(undefined);
    const { homes, busy } = this.state;
    this.update({ ...SIGNED_OUT, busy, ...(homes ? { homes } : {}) });
    return current;
  }

  private async listHomes(): Promise<void> {
    const homes = await this.platform.homes.list().catch(() => []);
    this.update({ homes: homes.map((home) => ({ ...home, open: home.id === this.current?.id })) });
  }

  /** Goes to another home of this device. The one that is open stays until the other is there. */
  openHome = (id: string): Promise<void> =>
    id === this.current?.id
      ? Promise.resolve()
      : this.perform(async () => {
          const next = await this.platform.homes.open(id);
          await this.listHomes();
          if (!next) throw new Error('This home asks you to sign in again.');
          await this.enter(next);
        }, 'This home could not be opened.');

  /** Leaves a home that is on this device but not open. */
  forgetHome = (id: string): Promise<void> =>
    id === this.current?.id
      ? this.disconnect()
      : this.perform(async () => {
          await this.platform.homes.forget(id);
          await this.listHomes();
        }, 'This home could not be removed.');

  controlDevice = async (
    target: DeviceTarget,
    intent: DeviceIntent,
    value?: unknown,
  ): Promise<void> => {
    await this.home?.controlDevice(target, intent, value);
  };
  setFavorite = async (id: string, favorite: boolean) => this.home?.setFavorite(id, favorite);
  setTheme = async (theme: Preferences['theme']) => this.home?.setTheme(theme);
  setLightGrouping = async (enabled: boolean) => this.home?.setLightGrouping(enabled);
  savePreferences = async (patch: Partial<Preferences>) => this.home?.savePreferences(patch);
  resetSeparatedLightGroups = async () => this.home?.resetSeparatedLightGroups();
  openDeviceAddress = (url: string, open: (url: string, hub: string) => Promise<void>) =>
    open(url, this.current?.url ?? '');

  /** The app came to the front or left it. Nothing runs in the background. */
  setActive(active: boolean): void {
    this.active = active;
    // The system may have started the app while the phone was locked. Now somebody is here.
    if (active && this.started && !this.found && !this.state.busy) {
      this.started = undefined;
      void this.start();
    }
    this.surface?.setActive(active);
    this.current?.setActive(active);
  }

  /** The system woke the app without a person. Looks at the home once and rests again. */
  async look(): Promise<void> {
    await this.start();
    if (!this.active) await this.surface?.look();
  }

  dispose(): void {
    this.discovery?.cancel();
    this.stopHome?.();
    this.wrist?.dispose();
    this.surface?.dispose();
    this.current?.close();
    this.disposed = true;
    this.listeners.clear();
  }
}

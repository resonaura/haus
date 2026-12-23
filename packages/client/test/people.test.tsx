// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Who is in the home, a way in for the next one, and the question on the device that comes in. */

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { HomeInvitation } from '@haus/core/pairing';
import { defaults } from '@haus/core/preferences';
import type { ManagementPort, ManagementRequest, PersonInHome } from '@haus/core/transport';
import { PeoplePanel } from '@haus/ui/components';
import { KgxUiProvider } from '@kgx/ui';
import {
  ClientLiveHome,
  type ClientLiveHomeRuntime,
  type ClientLiveHomeState,
} from '../src/home/live.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const PEOPLE: readonly PersonInHome[] = [
  { sessionId: 'a', name: 'Haus on a Mac', role: 'admin', since: 0, self: true },
  { sessionId: 'b', name: 'Phone of Boris', role: 'member', since: 0, self: false },
];
let root: Root | undefined;
const show = async (node: ReactNode) => {
  const page = document.createElement('div');
  document.body.append(page);
  root = createRoot(page);
  await act(async () => root?.render(node));
};
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const press = (selector: string) =>
  act(async () => {
    const target = find(selector);
    if (!target) throw new Error(`No ${selector} in: ${document.body.textContent}`);
    target.click();
  });
afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
});

function hub(refuse?: { status: number; path: RegExp; error?: string }) {
  const asked: ManagementRequest[] = [];
  let opened = 0;
  const management: ManagementPort = {
    management: async <T,>(request: ManagementRequest) => {
      asked.push(request);
      if (refuse?.path.test(request.path))
        throw Object.assign(new Error('no'), {
          status: refuse.status,
          detail: { error: refuse.error },
        });
      if (!request.path.endsWith('invitations')) return { people: PEOPLE } as T;
      const invitation = {
        sessionId: `way-${++opened}`,
        code: 'ABCD1234',
        homeId: 'home',
        expiresAt: Date.now() + 300_000,
        role: 'member',
      };
      return invitation as T;
    },
  };
  return { asked, management };
}
const panel = (management: ManagementPort, hubUrl: string, links: string[] = []) => (
  <KgxUiProvider>
    <PeoplePanel
      management={management}
      hubUrl={hubUrl}
      encodeQr={(link) => {
        links.push(link);
        return { size: 21, path: 'M0 0h1v1h-1z' };
      }}
    />
  </KgxUiProvider>
);

it('shows a way in that names the address of the hub, and shuts it again', async () => {
  const { asked, management } = hub();
  const links: string[] = [];
  await show(panel(management, 'http://hub.fixture:8080', links));
  expect(document.body.textContent).toContain('Phone of Boris');
  await press('#people-invite');
  expect(find('[aria-label="Invitation to this home"]')).not.toBeNull();
  expect(links.at(-1)).toBe(
    'haus://join?hub=http%3A%2F%2Fhub.fixture%3A8080&home=home&session=way-1&code=ABCD1234',
  );
  await press('#people-invitation-close');
  expect(find('#people-invitation')).toBeNull();
  expect(asked).toContainEqual({ method: 'DELETE', path: 'auth/people/invitations/way-1' });
});

it('does not send another device to an address that means this one', async () => {
  await show(panel(hub().management, 'http://127.0.0.1:8080'));
  await press('#people-invite');
  expect(find('[aria-label="Invitation to this home"]')).toBeNull();
  expect(find('#people-invitation')?.textContent).toContain('Open Haus on the other device');
});

it('asks before it sends somebody out, and offers no such thing for itself', async () => {
  const { asked, management } = hub();
  await show(panel(management, 'http://hub.fixture'));
  expect(find('[aria-label="Remove Haus on a Mac"]')).toBeNull();
  await press('[aria-label="Remove Phone of Boris"]');
  expect(asked.some(({ method }) => method === 'DELETE')).toBe(false);
  await press('[aria-label="Remove Phone of Boris from this home"]');
  expect(asked).toContainEqual({ method: 'DELETE', path: 'auth/people/b' });
});

it('says why the last administrator stays, and is not there for a hub that keeps no list', async () => {
  const last = { status: 409, path: /people\/b$/, error: 'last_administrator' };
  await show(panel(hub(last).management, 'http://hub.fixture'));
  await press('[aria-label="Remove Phone of Boris"]');
  await press('[aria-label="Remove Phone of Boris from this home"]');
  expect(find('[role=alert]')?.textContent).toContain('Somebody has to run this home');
  act(() => root?.unmount());
  document.body.replaceChildren();
  await show(panel(hub({ status: 404, path: /people$/ }).management, 'http://hub.fixture'));
  expect(find('#people-panel')).toBeNull();
});

it('asks the person before the hub of a link hears anything', async () => {
  const state: ClientLiveHomeState = {
    session: null,
    sessionKind: 'haus-hub',
    snapshot: null,
    preferences: defaults,
    preferenceStatus: 'offline',
    servers: [],
    scanning: false,
    busy: false,
    offline: false,
    pairingUrl: null,
    error: null,
  };
  const nothing = async () => undefined;
  const join = vi.fn(async (_invitation: HomeInvitation) => undefined);
  const runtime: ClientLiveHomeRuntime = {
    subscribe: () => () => undefined,
    getSnapshot: () => state,
    createCameraViewer: () => ({ request: nothing, clear: () => undefined }),
    start: nothing,
    scan: nothing,
    connect: nothing,
    cancelPairing: () => undefined,
    join,
    reconnect: nothing,
    disconnect: nothing,
    controlDevice: nothing,
    setFavorite: nothing,
    setTheme: nothing,
    setLightGrouping: nothing,
    savePreferences: nothing,
    resetSeparatedLightGroups: nothing,
    openDeviceAddress: nothing,
  };
  const invitation = {
    hubUrl: 'http://hub.fixture',
    homeId: 'home',
    sessionId: 'way',
    code: 'ABCD1234',
  };
  const done = vi.fn();
  await show(
    <ClientLiveHome
      runtime={runtime}
      viewportSize={{ width: 390, height: 844 }}
      invitation={invitation}
      onInvitationDone={done}
      renderWorkspace={() => null}
      renderDemo={() => null}
    />,
  );
  expect(document.body.textContent).toContain('hub.fixture');
  expect(document.body.textContent).not.toContain('ABCD1234');
  expect(join).not.toHaveBeenCalled();
  await press('#invitation-decline');
  expect(done).toHaveBeenCalledOnce();
  expect(join).not.toHaveBeenCalled();
  await press('#invitation-join');
  expect(join).toHaveBeenCalledWith(invitation);
  expect(done).toHaveBeenCalledTimes(2);
});

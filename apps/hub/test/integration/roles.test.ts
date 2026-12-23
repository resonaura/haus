/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * E05: somebody is let in with a role, gets another one while the app is open, and is sent out. The
 * hub decides at once, and the open app follows without being started again.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  invitePerson,
  readPeople,
  removePerson,
  setPersonRole,
  type OpenInvitation,
  type PersonRole,
} from '@haus/core/transport';
import { formatInvitation, parseInvitation, type HomeInvitation } from '@haus/core/pairing';
import { TestHub, type Person } from './support/hub.js';
import { Phone } from './support/phone.js';

describe('people of a home', () => {
  let hub: TestHub;
  let anna: Person;
  let boris: Person;

  const port = ({ home }: Person) => home.home.managementPort;
  const rights = ({ home }: Person) => home.home.getSnapshot().rights;
  const names = async (person: Person) =>
    Object.fromEntries((await readPeople(port(person)))?.map(({ role, self }) => [self, role]) ?? []);
  /** What the camera of the other phone makes of the picture on this one. */
  const seen = (invitation: OpenInvitation): HomeInvitation => {
    const link = formatInvitation({ ...invitation, hubUrl: hub.origin });
    const read = parseInvitation(link);
    if (!read) throw new Error('not an invitation');
    return read;
  };
  const other = async () => {
    const people = await readPeople(port(anna));
    return people?.find(({ self }) => !self)?.sessionId ?? '';
  };

  beforeAll(async () => {
    hub = await TestHub.open();
    anna = await hub.letIn();
  }, 60_000);
  afterAll(() => hub?.close(), 60_000);

  it('lets somebody in with the role that was chosen, once', async () => {
    const invitation = seen(await invitePerson(port(anna), 'member'));
    // The app of Boris asks to run the home, as every app does.
    boris = await hub.join(invitation);
    expect(rights(boris)).toMatchObject({ control: true, administer: false });
    expect(await names(anna)).toEqual({ true: 'admin', false: 'member' });
    await expect(hub.join(invitation)).rejects.toThrow();
  }, 30_000);

  it('does not send a code to a home that is another one', async () => {
    const invitation = { ...seen(await invitePerson(port(anna), 'admin')), homeId: 'elsewhere' };
    await expect(new Phone().manager().join(invitation)).rejects.toThrow('another home');
  });

  it('tells nobody but the people who run the home who is in it', async () => {
    expect(await readPeople(port(boris))).toBeUndefined();
    await expect(invitePerson(port(boris), 'admin')).rejects.toMatchObject({ status: 403 });
    await expect(setPersonRole(port(boris), await other(), 'admin')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('changes what an open app may do, without starting it again', async () => {
    const become = async (role: PersonRole, administer: boolean) => {
      await setPersonRole(port(anna), await other(), role);
      await vi.waitFor(() => expect(rights(boris)).toMatchObject({ administer }), 5000);
    };
    await become('admin', true);
    expect(await names(boris)).toEqual({ true: 'admin', false: 'admin' });
    await become('guest', false);
    expect(await readPeople(port(boris))).toBeUndefined();
  }, 30_000);

  it('never leaves a home without somebody who runs it', async () => {
    const me = (await readPeople(port(anna)))?.find(({ self }) => self)?.sessionId ?? '';
    await expect(setPersonRole(port(anna), me, 'guest')).rejects.toMatchObject({ status: 409 });
    await expect(removePerson(port(anna), me)).rejects.toMatchObject({ status: 409 });
    expect(rights(anna)).toMatchObject({ administer: true });
  });

  it('sends somebody out while the app is open', async () => {
    await removePerson(port(anna), await other());
    await vi.waitFor(() => expect(boris.manager.status).toBe('reauth-required'), 10_000);
    expect(await names(anna)).toEqual({ true: 'admin' });
    await expect(hub.api(boris, 'devices')).rejects.toThrow('401');
  }, 30_000);
});

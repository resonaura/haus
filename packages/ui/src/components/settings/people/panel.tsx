/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useState } from 'react';
import {
  cancelInvitation,
  invitePerson,
  readPeople,
  removePerson,
  setPersonRole,
  type ManagementPort,
  type OpenInvitation,
  type PersonInHome,
  type PersonRole,
} from '@haus/core/transport';
import { colorToken, corners, insets, pct, px, SolidMaterial } from '@kgx/ir';
import { KgxButton, Row, Stack, Text } from '@kgx/ui';
import { UiIcon } from '../../icon.js';
import type { HomeKitBridgeQrSvg } from '../bridge-editor.js';
import { InvitationCard } from './invitation.js';
import { RoleSelect } from './roles.js';

/** What went wrong, for the person who tried it. */
function reasonOf(error: unknown): string {
  const code = (value: unknown) =>
    typeof value === 'object' && value !== null
      ? String(Reflect.get(value, 'error') ?? Reflect.get(value, 'message') ?? '')
      : '';
  const detail = typeof error === 'object' && error !== null && Reflect.get(error, 'detail');
  return /last_administrator/.test(`${code(error)} ${code(detail)}`)
    ? 'Somebody has to run this home. Give the role to another device first.'
    : 'The Hub did not do that. Try again.';
}

/** The devices that are signed in to this home, what each may do, and a way in for the next one. */
export function PeoplePanel({
  management,
  hubUrl,
  busy: paused = false,
  encodeQr,
}: {
  readonly management: ManagementPort;
  /** Where this device finds the hub. Another one is sent to the same place. */
  readonly hubUrl?: string;
  readonly busy?: boolean;
  readonly encodeQr?: (link: string) => HomeKitBridgeQrSvg | undefined;
}) {
  const [people, setPeople] = useState<readonly PersonInHome[]>();
  const [invitation, setInvitation] = useState<OpenInvitation>();
  const [leaving, setLeaving] = useState<string>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const busy = paused || working;

  const read = useCallback(
    () =>
      readPeople(management).then(setPeople, () => {
        /* The page says already that the hub is away. */
      }),
    [management],
  );
  useEffect(() => void read(), [read]);

  const run = async (work: () => Promise<unknown>) => {
    setWorking(true);
    setError('');
    try {
      await work();
    } catch (failure) {
      setError(reasonOf(failure));
    } finally {
      await read();
      setWorking(false);
    }
  };
  /** One way in is open at a time, and none after the person is done here. */
  const invite = (role?: PersonRole) =>
    run(async () => {
      if (invitation) await cancelInvitation(management, invitation.sessionId);
      setInvitation(role && (await invitePerson(management, role)));
    });
  // Only somebody who runs the home is told who is in it, and only by a hub that keeps a list.
  if (!people) return null;
  return (
    <Stack
      id="people-panel"
      style={{
        layout: { width: pct(100), padding: insets(20), gap: px(14) },
        material: new SolidMaterial(colorToken('card')),
        border: { width: 1, color: colorToken('border') },
        corners: corners(24),
      }}
    >
      <Row justify="between" gapPx={12} wrap>
        <Text size={16} weight={600}>
          People and devices
        </Text>
        <KgxButton
          id="people-invite"
          size="sm"
          variant="plain"
          disabled={busy}
          onPress={() => void invite('member')}
        >
          <Row gapPx={6}>
            <UiIcon name="plus" size={14} />
            <Text size={12.5}>Invite</Text>
          </Row>
        </KgxButton>
      </Row>
      {invitation && (
        <InvitationCard
          invitation={invitation}
          hubUrl={hubUrl}
          busy={busy}
          encodeQr={encodeQr}
          onRole={(role) => void invite(role)}
          onClose={() => void invite()}
        />
      )}
      {people.map((person) => (
        <Row
          key={person.sessionId}
          justify="between"
          gapPx={12}
          wrap
          style={{ layout: { width: pct(100) } }}
        >
          <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(150) } }}>
            <Text size={14} weight={600}>
              {person.name}
            </Text>
            <Text size={12} tone="secondary">
              {`${person.self ? 'This device' : 'Signed in'} · since ${new Date(person.since).toLocaleDateString()}`}
            </Text>
          </Stack>
          {leaving === person.sessionId ? (
            <Row gapPx={8}>
              <KgxButton
                size="sm"
                variant="danger"
                disabled={busy}
                aria-label={`Remove ${person.name} from this home`}
                onPress={() => {
                  setLeaving(undefined);
                  void run(() => removePerson(management, person.sessionId));
                }}
              >
                Remove
              </KgxButton>
              <KgxButton size="sm" variant="plain" onPress={() => setLeaving(undefined)}>
                Keep
              </KgxButton>
            </Row>
          ) : (
            <Row gapPx={8} align="center">
              <RoleSelect
                id={`person-role-${person.sessionId}`}
                label={`What ${person.name} may do`}
                role={person.role}
                disabled={busy}
                onRole={(role) => void run(() => setPersonRole(management, person.sessionId, role))}
              />
              {!person.self && (
                <KgxButton
                  size="sm"
                  variant="plain"
                  disabled={busy}
                  aria-label={`Remove ${person.name}`}
                  onPress={() => setLeaving(person.sessionId)}
                >
                  Remove
                </KgxButton>
              )}
            </Row>
          )}
        </Row>
      ))}
      {error && (
        <Text size={12.5} tone="critical" role="alert">
          {error}
        </Text>
      )}
    </Stack>
  );
}

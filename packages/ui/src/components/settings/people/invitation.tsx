/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import { formatInvitation } from '@haus/core/pairing';
import type { OpenInvitation, PersonRole } from '@haus/core/transport';
import { colorToken, corners, insets, pct, rgba, SolidMaterial } from '@kgx/ir';
import { Box, KgxButton, Row, Stack, Text, VectorGraphic } from '@kgx/ui';
import type { HomeKitBridgeQrSvg } from '../bridge-editor.js';
import { RoleSelect } from './roles.js';

/** This device calls the hub by a name that means itself on any other one. */
const isOwnAddress = (url: string): boolean => /^https?:\/\/(127\.|localhost|\[::1\])/i.test(url);

/** The way into a home for one device, for as long as it is open. */
export function InvitationCard({
  invitation,
  hubUrl,
  busy,
  encodeQr,
  onRole,
  onClose,
}: {
  readonly invitation: OpenInvitation;
  readonly hubUrl?: string;
  readonly busy: boolean;
  readonly encodeQr?: (link: string) => HomeKitBridgeQrSvg | undefined;
  readonly onRole: (role: PersonRole) => void;
  readonly onClose: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((invitation.expiresAt - now) / 1_000));
  const reachable = hubUrl && !isOwnAddress(hubUrl) ? hubUrl : undefined;
  const qr =
    reachable && seconds > 0
      ? encodeQr?.(formatInvitation({ ...invitation, hubUrl: reachable }))
      : undefined;
  return (
    <Stack
      id="people-invitation"
      gapPx={14}
      style={{
        layout: { width: pct(100), padding: insets(16) },
        material: new SolidMaterial(colorToken('surfaceSecondary')),
        corners: corners(18),
      }}
    >
      <Row justify="between" gapPx={12} wrap>
        <RoleSelect
          id="people-invitation-role"
          label="What the next device may do"
          role={invitation.role}
          disabled={busy}
          onRole={onRole}
        />
        <KgxButton id="people-invitation-close" size="sm" variant="plain" onPress={onClose}>
          Done
        </KgxButton>
      </Row>
      {qr ? (
        <Stack align="center" gapPx={10} style={{ layout: { width: pct(100) } }}>
          <Box
            style={{
              layout: { padding: insets(12) },
              material: new SolidMaterial(rgba(255, 255, 255)),
              corners: corners(14),
            }}
          >
            <VectorGraphic
              viewWidth={qr.size}
              viewHeight={qr.size}
              width={184}
              height={184}
              role="img"
              ariaLabel="Invitation to this home"
              paths={[{ d: qr.path, fill: 'black' }]}
            />
          </Box>
          <Text size={12.5} tone="secondary" style={{ typography: { align: 'center' } }}>
            Point the camera of the other device at this. It has to be on the network of the home.
          </Text>
        </Stack>
      ) : (
        <Text size={12.5} tone="secondary">
          {seconds === 0
            ? 'This invitation is over. Choose a role to open another.'
            : 'Open Haus on the other device and find this home there. Its code comes to your notifications.'}
        </Text>
      )}
      {qr && (
        <Text size={12} tone="muted" role="timer" style={{ typography: { align: 'center' } }}>
          {`Works once, for ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}
        </Text>
      )}
    </Stack>
  );
}

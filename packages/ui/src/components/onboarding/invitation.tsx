/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { pct } from '@kgx/ir';
import { KgxButton, Stack } from '@kgx/ui';
import { formatHostLabel, OnboardingAlert, OnboardingBrandHero } from './parts.js';
import { OnboardingShell } from './shell.js';
import type { OnboardingShellProps } from './types.js';

/**
 * Asks before this device goes to a home that a link names. Anything can open a link, so the hub at
 * that address hears nothing until a person says yes.
 */
export function InvitationScreen({
  hubUrl,
  busy,
  error,
  onJoin,
  onDecline,
  ...shell
}: {
  readonly hubUrl: string;
  readonly busy: boolean;
  readonly error?: string;
  readonly onJoin: () => void;
  readonly onDecline: () => void;
} & Pick<OnboardingShellProps, 'fullscreen' | 'safeArea' | 'windowControls'>) {
  return (
    <OnboardingShell {...shell} maxWidthPx={460} contentKey="invitation">
      <Stack align="center" gapPx={18} style={{ layout: { width: pct(100) } }}>
        <OnboardingBrandHero
          centered
          icon="house"
          title="Join this home?"
          subtitle={`The Hub at ${formatHostLabel(hubUrl)} lets this device in. Say yes only if somebody of that home has just shown you the invitation.`}
        />
        {error && <OnboardingAlert tone="critical" message={error} />}
        <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
          <KgxButton
            id="invitation-join"
            variant="filled"
            fullWidth
            disabled={busy}
            onPress={onJoin}
          >
            {busy ? 'Joining…' : 'Join'}
          </KgxButton>
          <KgxButton
            id="invitation-decline"
            variant="plain"
            fullWidth
            disabled={busy}
            onPress={onDecline}
          >
            Not now
          </KgxButton>
        </Stack>
      </Stack>
    </OnboardingShell>
  );
}

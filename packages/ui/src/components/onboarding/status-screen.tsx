/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  colorToken,
  corners,
  insets,
  mixColor,
  pct,
  px,
  transparentColor,
} from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { useHausUi } from '../../primitives/context.js';
import { HausButton } from '../../primitives/controls.js';
import { Box, Row, Stack, Text } from '../../primitives/elements.js';
import { HausSpinner } from '../../primitives/spinner.js';
import { ManagementStatusPill } from '../brand/glass-controls.js';
import { UiIcon } from '../icon.js';
import { formatHostLabel, OnboardingAlert, OnboardingBrandHero } from './parts.js';
import { OnboardingShell } from './shell.js';
import type { HomeConnectionStatusScreenProps } from './types.js';

/**
 * Centered, traffic-light-safe status screen for startup session loading,
 * reconnecting/offline recovery, and credential-store errors.
 */
export function HomeConnectionStatusScreen({
  kind,
  session,
  busy = false,
  offline = false,
  error,
  title,
  subtitle,
  windowControls,
  trafficLights = false,
  fullscreen = false,
  safeArea,
  primaryActionLabel,
  onPrimaryAction,
  onReconnect,
  onDisconnect,
  onManageConnection,
  onExploreDemo,
  exploreDemoLabel = 'Explore demo home',
}: HomeConnectionStatusScreenProps) {
  const { theme } = useHausUi();
  const dark = theme.mode === 'dark';

  const topTrailing = onExploreDemo ? (
    <HausButton
      id="onboarding-explore-demo"
      variant="plain"
      size="sm"
      disabled={busy}
      onPress={onExploreDemo}
    >
      {exploreDemoLabel}
    </HausButton>
  ) : undefined;

  if (kind === 'opening') {
    return (
      <OnboardingShell
        maxWidthPx={440}
        contentKey="status-opening"
        windowControls={windowControls}
        trafficLights={trafficLights}
        fullscreen={fullscreen}
        safeArea={safeArea}
        topTrailing={topTrailing}
      >
        <Stack align="center" gapPx={20} style={{ layout: { width: pct(100) } }}>
          <OnboardingBrandHero
            centered
            icon="house"
            title={title ?? 'Opening your Home'}
            subtitle={subtitle ?? 'Preparing your saved session and local connections…'}
          />
          <Row
            role="status"
            align="center"
            justify="center"
            gapPx={10}
            style={{
              layout: {
                padding: insets(10, 16),
              },
              material: new SolidMaterial(
                mixColor(transparentColor, colorToken('ink'), dark ? 0.05 : 0.035),
              ),
              border: { width: 1, color: colorToken('borderSubtle') },
              corners: corners(999, 'round'),
            }}
          >
            <HausSpinner size={16} label="Opening session" />
            <Text size={12.5} tone="secondary">
              Opening the desktop session store…
            </Text>
          </Row>
        </Stack>
      </OnboardingShell>
    );
  }

  if (kind === 'error') {
    return (
      <OnboardingShell
        maxWidthPx={460}
        contentKey="status-error"
        windowControls={windowControls}
        trafficLights={trafficLights}
        fullscreen={fullscreen}
        safeArea={safeArea}
        topTrailing={topTrailing}
      >
        <Stack align="center" gapPx={18} style={{ layout: { width: pct(100) } }}>
          <OnboardingBrandHero
            centered
            icon="shield-alert"
            tone="danger"
            title={title ?? 'Couldn’t open your Home'}
            subtitle={subtitle ?? 'Haus could not access your saved session right now.'}
          />
          {error && <OnboardingAlert tone="critical" message={error} />}
          {onPrimaryAction && (
            <HausButton
              id="onboarding-error-action"
              variant="filled"
              fullWidth
              onPress={onPrimaryAction}
            >
              {primaryActionLabel ?? 'Back to demo home'}
            </HausButton>
          )}
        </Stack>
      </OnboardingShell>
    );
  }

  const hasIssue = Boolean(error || offline || !busy);
  const resolvedTitle =
    title ??
    (session?.name
      ? busy && !error
        ? `Connecting to ${session.name}`
        : session.name
      : 'Connecting to your Home');
  const resolvedSubtitle =
    subtitle ??
    (busy && !error
      ? 'Getting your rooms, accessories, and cameras ready.'
      : 'Check that your Hub is powered on and reachable on this network.');

  return (
    <OnboardingShell
      maxWidthPx={480}
      contentKey="status-connecting"
      windowControls={windowControls}
      trafficLights={trafficLights}
      fullscreen={fullscreen}
      safeArea={safeArea}
      topTrailing={topTrailing}
      footerNote="Your credentials stay stored locally on this device."
    >
      <Stack align="center" gapPx={18} style={{ layout: { width: pct(100) } }}>
        <OnboardingBrandHero
          centered
          icon={error ? 'shield-alert' : offline ? 'wifi' : 'house'}
          tone={error ? 'danger' : offline ? 'warning' : 'neutral'}
          title={resolvedTitle}
          subtitle={resolvedSubtitle}
        />

        {session && (
          <Row
            align="center"
            justify="center"
            gapPx={8}
            wrap
            style={{
              layout: {
                padding: insets(7, 12),
              },
              material: new SolidMaterial(
                mixColor(transparentColor, colorToken('ink'), dark ? 0.05 : 0.035),
              ),
              border: { width: 1, color: colorToken('borderSubtle') },
              corners: corners(999, 'round'),
            }}
          >
            <UiIcon name={session.kind === 'home-assistant' ? 'wifi' : 'server'} size={13} />
            <Text size={11.5} mono tone="secondary">
              {formatHostLabel(session.url)}
            </Text>
            <ManagementStatusPill
              label={session.kind === 'home-assistant' ? 'Home Assistant' : 'Haus Hub'}
              tone="neutral"
            />
          </Row>
        )}

        {busy && !error && (
          <Row
            role="status"
            align="center"
            justify="center"
            gapPx={10}
            style={{ layout: { padding: insets(4, 0) } }}
          >
            <HausSpinner size={18} label="Connecting" />
            <Text size={13} tone="secondary">
              Reaching your Home…
            </Text>
          </Row>
        )}

        {error && <OnboardingAlert tone="critical" message={error} />}
        {offline && !error && (
          <OnboardingAlert
            tone="warning"
            role="status"
            message="Waiting for the Hub. Controls are paused until the connection returns."
          />
        )}

        {hasIssue && (
          <Stack gapPx={10} style={{ layout: { width: pct(100), padding: insets(2, 0, 0, 0) } }}>
            {onReconnect && (
              <HausButton
                id="hub-reconnect"
                variant="filled"
                fullWidth
                loading={busy}
                disabled={busy}
                icon={<UiIcon name="refresh-cw" size={15} />}
                onPress={onReconnect}
              >
                {busy ? 'Reconnecting…' : 'Try again'}
              </HausButton>
            )}
            <Row gapPx={8} justify="center" wrap style={{ layout: { width: pct(100) } }}>
              {onManageConnection && (
                <Box style={{ layout: { flexGrow: 1, minWidth: px(140) } }}>
                  <HausButton
                    id="hub-manage-connection"
                    variant="plain"
                    fullWidth
                    disabled={busy}
                    icon={<UiIcon name="arrow-left-right" size={15} />}
                    onPress={onManageConnection}
                  >
                    Switch Home
                  </HausButton>
                </Box>
              )}
              {onDisconnect && (
                <Box style={{ layout: { flexGrow: 1, minWidth: px(120) } }}>
                  <HausButton
                    id="hub-sign-out"
                    variant="plain"
                    fullWidth
                    disabled={busy}
                    icon={<UiIcon name="unplug" size={15} />}
                    onPress={onDisconnect}
                  >
                    Sign out
                  </HausButton>
                </Box>
              )}
            </Row>
          </Stack>
        )}
      </Stack>
    </OnboardingShell>
  );
}

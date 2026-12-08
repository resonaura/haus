/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useState } from 'react';
import {
  ManagementStatusPill,
  OnboardingAlert,
  OnboardingBrandHero,
  OnboardingField,
  OnboardingShell,
  UiIcon,
} from '@haus/ui/components';
import { colorToken, corners, insets, pct, px } from '@haus/ui/ir';
import { SolidMaterial } from '@haus/ui/ir';
import { Box, HausButton, HausSpinner, Row, Stack, Text } from '@haus/ui/primitives';
import type { WebRuntimeState } from '../hub/state.js';

export interface WebPairingGateProps {
  readonly state: WebRuntimeState;
  readonly onRequestPairing: (clientName?: string) => void;
  readonly onCompletePairing: (code: string, clientName?: string) => void;
  readonly onCancelPairing: () => void;
  readonly onRetryStatus: () => void;
  readonly onExploreDemo: () => void;
}

function formatCountdown(expiresAt: number, now: number): string {
  const remainingSec = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Session-bound browser pairing & onboarding view rendered exclusively with `@haus/ui` primitives.
 * Matches the native Haus pairing flow while binding credentials strictly to an HttpOnly browser session.
 */
export function WebPairingGate({
  state,
  onRequestPairing,
  onCompletePairing,
  onCancelPairing,
  onRetryStatus,
  onExploreDemo,
}: WebPairingGateProps) {
  const [code, setCode] = useState('');
  const [browserLabel, setBrowserLabel] = useState('');
  const [now, setNow] = useState(() => Date.now());

  const pending = state.pendingPairing;
  const expired = Boolean(pending && now >= pending.expiresAt);

  useEffect(() => {
    if (!pending) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pending?.pairingSessionId, pending?.expiresAt]);

  useEffect(() => {
    if (!pending) setCode('');
  }, [pending?.pairingSessionId]);

  const httpsUpgradeUrl =
    !state.transport.secure && state.transport.browserHttpsPort
      ? `https://${window.location.hostname}:${state.transport.browserHttpsPort}${window.location.pathname}`
      : undefined;

  const topTrailing = (
    <Row align="center" gapPx={8}>
      {httpsUpgradeUrl && (
        <HausButton
          id="web-upgrade-https"
          variant="plain"
          size="sm"
          icon={<UiIcon name="shield-check" size={14} />}
          onPress={() => window.location.assign(httpsUpgradeUrl)}
        >
          Switch to HTTPS
        </HausButton>
      )}
      <HausButton id="web-explore-demo" variant="plain" size="sm" onPress={onExploreDemo}>
        Explore demo
      </HausButton>
    </Row>
  );

  if (state.phase === 'checking' || state.phase === 'loading') {
    return (
      <OnboardingShell
        topTrailing={topTrailing}
        footerNote="Session-only HttpOnly cookie · zero tokens stored in browser storage"
      >
        <Stack
          align="center"
          gapPx={16}
          style={{ layout: { width: pct(100), padding: insets(16, 0) } }}
        >
          <HausSpinner
            id="web-loading-spinner"
            size={26}
            label={state.phase === 'loading' ? 'Loading home' : 'Checking Hub session'}
          />
          <OnboardingBrandHero
            centered
            icon="house"
            title={state.phase === 'loading' ? 'Opening your home…' : 'Connecting to Haus Hub…'}
            subtitle={state.hub?.homeName ?? state.hub?.name ?? window.location.host}
          />
        </Stack>
      </OnboardingShell>
    );
  }

  const hubName = state.hub?.homeName ?? state.hub?.name ?? 'Haus Hub';
  const isFirstSetup = state.hub?.onboarded === false;
  const normalizedCode = code.replace(/[^A-Za-z0-9]/g, '');
  const submitDisabled =
    state.busy || expired || (!pending?.firstOnboarding && normalizedCode.length < 6);

  return (
    <OnboardingShell
      contentKey={pending ? `pair-${pending.pairingSessionId}` : 'pair-start'}
      topTrailing={topTrailing}
      footerNote="Bound to this browser session via HttpOnly SameSite=Strict cookies · revocable like any client"
    >
      <Stack gapPx={16} style={{ layout: { width: pct(100) } }}>
        <OnboardingBrandHero
          icon={pending ? 'shield-check' : 'house'}
          step={
            pending
              ? { current: 2, total: 2, label: 'Verify pairing code' }
              : { current: 1, total: 2, label: 'Pair browser session' }
          }
          title={pending ? `Pair with ${hubName}` : `Welcome to ${hubName}`}
          subtitle={
            pending
              ? 'Approve this browser like any regular Haus client. Your session automatically ends when this browser closes.'
              : 'Pair this browser as a session-bound Haus client. No tokens are stored in browser storage.'
          }
        />

        <Row
          align="center"
          justify="between"
          gapPx={10}
          wrap
          style={{
            layout: {
              width: pct(100),
              padding: insets(11, 14),
            },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(16),
          }}
        >
          <Row align="center" gapPx={10} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Box
              style={{
                layout: {
                  width: px(34),
                  height: px(34),
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                },
                material: new SolidMaterial(colorToken('surface')),
                corners: corners(10),
              }}
            >
              <UiIcon name={state.transport.secure ? 'shield-check' : 'wifi'} size={17} />
            </Box>
            <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
              <Text size={13} weight={600} style={{ typography: { maxLines: 1, truncate: true } }}>
                {hubName}
              </Text>
              <Text
                size={11.5}
                tone="muted"
                mono
                style={{ typography: { maxLines: 1, truncate: true } }}
              >
                {window.location.host}
                {state.hub ? ` · ${state.hub.homeId}` : ''}
              </Text>
            </Stack>
          </Row>
          <ManagementStatusPill
            label={state.transport.secure ? 'HTTPS · Host-locked' : 'Local HTTP'}
            tone={state.transport.secure ? 'success' : 'warning'}
            showDot
          />
        </Row>

        {!state.transport.secure && httpsUpgradeUrl && (
          <OnboardingAlert
            tone="info"
            role="status"
            message="For stronger cookie isolation (__Host- Secure cookie), switch to this Hub's local HTTPS address before pairing."
          />
        )}

        {state.notice && <OnboardingAlert tone="info" role="status" message={state.notice} />}
        {state.error && <OnboardingAlert tone="critical" message={state.error} />}

        {pending ? (
          <Stack gapPx={14} style={{ layout: { width: pct(100) } }}>
            <OnboardingField
              id="web-pairing-code"
              label="Pairing code"
              icon="key-round"
              mono
              value={code}
              placeholder="XXXX - XXXX"
              hint={
                expired
                  ? 'This pairing code expired. Go back to request a fresh code.'
                  : `Open Haus on an already-connected device and enter the 8-character code shown there. Expires in ${formatCountdown(pending.expiresAt, now)}.`
              }
              maxLength={32}
              disabled={state.busy || expired}
              autoFocus
              onChange={setCode}
              onSubmit={() => {
                if (!submitDisabled) onCompletePairing(code, browserLabel);
              }}
            />

            <OnboardingField
              id="web-client-label"
              label="Session label (optional)"
              icon="laptop"
              value={browserLabel}
              placeholder="Living Room Browser"
              hint="Shown in paired clients so you can identify or revoke this browser session anytime."
              maxLength={64}
              disabled={state.busy}
              onChange={setBrowserLabel}
              onSubmit={() => {
                if (!submitDisabled) onCompletePairing(code, browserLabel);
              }}
            />

            <Row gapPx={10} align="center" wrap style={{ layout: { width: pct(100) } }}>
              <HausButton
                id="web-cancel-pairing"
                variant="plain"
                icon={<UiIcon name="arrow-left" size={15} />}
                disabled={state.busy}
                onPress={onCancelPairing}
              >
                Cancel
              </HausButton>
              <Box style={{ layout: { flexGrow: 1, minWidth: px(180) } }}>
                <HausButton
                  id="web-confirm-pairing"
                  variant="filled"
                  fullWidth
                  loading={state.busy}
                  disabled={submitDisabled}
                  onPress={() => onCompletePairing(code, browserLabel)}
                >
                  {state.busy ? 'Verifying…' : 'Confirm pairing'}
                  <UiIcon name="arrow-right" size={15} />
                </HausButton>
              </Box>
            </Row>
          </Stack>
        ) : (
          <Stack gapPx={14} style={{ layout: { width: pct(100) } }}>
            <OnboardingField
              id="web-client-label"
              label="Session label (optional)"
              icon="laptop"
              value={browserLabel}
              placeholder="Workstation Browser"
              hint="Identify this browser in your Hub's connected devices list."
              maxLength={64}
              disabled={state.busy}
              onChange={setBrowserLabel}
              onSubmit={() => {
                if (!state.busy && state.hub) onRequestPairing(browserLabel);
              }}
            />

            <Row gapPx={10} align="center" wrap style={{ layout: { width: pct(100) } }}>
              {!state.hub ? (
                <Box style={{ layout: { flexGrow: 1 } }}>
                  <HausButton
                    id="web-retry-hub"
                    variant="filled"
                    fullWidth
                    loading={state.busy}
                    onPress={onRetryStatus}
                  >
                    Retry Hub connection
                  </HausButton>
                </Box>
              ) : (
                <Box style={{ layout: { flexGrow: 1 } }}>
                  <HausButton
                    id="web-start-pairing"
                    variant="filled"
                    fullWidth
                    loading={state.busy}
                    disabled={state.busy}
                    onPress={() => onRequestPairing(browserLabel)}
                  >
                    {state.busy
                      ? 'Starting pairing…'
                      : isFirstSetup
                        ? 'Set up this Home'
                        : 'Pair this browser'}
                    <UiIcon name="arrow-right" size={15} />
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

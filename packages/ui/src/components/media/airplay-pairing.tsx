/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useState } from 'react';
import { colorToken, corners, insets, pct, px, rgba, SolidMaterial } from '../../ir/index.js';
import { HausButton, Row, Stack, Text, TextInput } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';

export interface AirPlayPairingPromptState {
  readonly sessionId?: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly host?: string;
  readonly port?: number;
  readonly stage: 'starting' | 'awaiting-pin' | 'confirming' | 'error';
  readonly error?: string;
}

export interface AirPlayPairingUiControl {
  readonly prompt?: AirPlayPairingPromptState;
  readonly onSubmitPin: (pin: string) => void;
  readonly onRetry: () => void;
  readonly onCancel: () => void;
  readonly onStartFromError?: () => void;
}

export function AirPlayPairingBanner({ control }: { readonly control: AirPlayPairingUiControl }) {
  const prompt = control.prompt;
  const [pin, setPin] = useState('');

  useEffect(() => {
    setPin('');
  }, [prompt?.sessionId, prompt?.deviceId]);

  if (!prompt) return null;

  const busy = prompt.stage === 'starting' || prompt.stage === 'confirming';
  const canSubmit = !busy && prompt.stage === 'awaiting-pin' && pin.trim().length >= 4;
  const submit = () => {
    if (canSubmit) control.onSubmitPin(pin.trim());
  };

  const subtitle =
    prompt.stage === 'starting'
      ? 'Requesting a 4-digit pairing code on your TV screen…'
      : prompt.stage === 'confirming'
        ? 'Verifying code and saving pairing…'
        : prompt.stage === 'error'
          ? (prompt.error ?? 'Pairing failed. Request a new code on your TV and try again.')
          : 'Enter the 4-digit code shown on your TV screen. Haus saves the pairing so you only do this once.';

  return (
    <Stack
      id="airplay-pin-pairing-banner"
      role="alert"
      gapPx={10}
      style={{
        layout: { width: pct(100), padding: insets(12, 14) },
        material: new SolidMaterial(
          prompt.stage === 'error' ? rgba(255, 69, 58, 0.14) : rgba(10, 132, 255, 0.14),
        ),
        border: {
          width: 1,
          color: prompt.stage === 'error' ? rgba(255, 69, 58, 0.4) : rgba(10, 132, 255, 0.4),
        },
        corners: corners(14),
      }}
    >
      <Row justify="between" align="center" gapPx={12} wrap style={{ layout: { width: pct(100) } }}>
        <Row align="center" gapPx={10} style={{ layout: { flexGrow: 1, minWidth: px(220) } }}>
          <Stack
            align="center"
            justify="center"
            style={{
              layout: { width: px(32), height: px(32) },
              material: new SolidMaterial(rgba(10, 132, 255, 0.22)),
              corners: corners(9),
            }}
          >
            <UiIcon name="tv" size={16} />
          </Stack>
          <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Text size={13} weight={600}>
              {`Enter AirPlay code for ${prompt.deviceName}`}
            </Text>
            <Text size={11.5} tone={prompt.stage === 'error' ? 'critical' : 'muted'}>
              {subtitle}
            </Text>
          </Stack>
        </Row>

        <Row align="center" gapPx={8} wrap>
          {prompt.stage !== 'error' && (
            <>
              <TextInput
                id="airplay-pin-input"
                ariaLabel="AirPlay 4-digit pairing code"
                inputMode="numeric"
                maxLength={16}
                placeholder="0000"
                autoFocus
                disabled={busy}
                value={pin}
                onChange={setPin}
                onSubmit={submit}
                style={{
                  layout: { width: px(120), minHeight: px(34), padding: insets(6, 10) },
                  corners: corners(8),
                  border: { width: 1, color: colorToken('border') },
                  material: new SolidMaterial(colorToken('surface')),
                  typography: { color: colorToken('textPrimary'), size: 15, weight: 600 },
                }}
              />
              <HausButton
                id="airplay-pin-submit"
                size="sm"
                variant="filled"
                disabled={!canSubmit}
                onPress={submit}
              >
                {prompt.stage === 'confirming' ? 'Pairing…' : 'Pair & Connect'}
              </HausButton>
            </>
          )}
          {prompt.stage === 'error' && (
            <HausButton id="airplay-pin-retry" size="sm" variant="filled" onPress={control.onRetry}>
              Request new code
            </HausButton>
          )}
          <HausButton id="airplay-pin-cancel" size="sm" variant="plain" onPress={control.onCancel}>
            Cancel
          </HausButton>
        </Row>
      </Row>
    </Stack>
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState, useSyncExternalStore } from 'react';
import type { WristPort, WristPortState } from '@haus/core/wrist';
import { colorToken, corners, insets, pct, px, SolidMaterial } from '@kgx/ir';
import { KgxButton, KgxTextField, Row, Stack, Text } from '@kgx/ui';

/** How the watch gets to the home now, in a sentence. */
export function watchState({ watch, alone }: WristPortState): string {
  if (!watch?.app) return 'Open Haus on your watch once to see your home there.';
  if (alone === 'yes') return 'Works through this phone, and by itself when the phone is away.';
  return alone === 'no'
    ? 'Works while this phone is near.'
    : 'Works while this phone is near. This hub talks only to the phone.';
}

/** The watch that belongs to this phone. Without one there is nothing here. */
export function WatchPanel({ port }: { readonly port: WristPort }) {
  const state = useSyncExternalStore(port.subscribe, port.getSnapshot, port.getSnapshot);
  const [asks, setAsks] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { watch, alone } = state;
  if (!watch) return null;
  const invite = async () => {
    setBusy(true);
    setError('');
    try {
      const next = await port.invite(asks ? code.trim() : undefined);
      setAsks(next === 'code');
      setCode('');
    } catch {
      // A code belongs to one attempt.
      setAsks(false);
      setError('The watch was not let in. Open Haus on it, keep it near, and try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack
      style={{
        layout: { width: pct(100), padding: insets(20), gap: px(14) },
        material: new SolidMaterial(colorToken('card')),
        border: { width: 1, color: colorToken('border') },
        corners: corners(24),
      }}
    >
      <Stack gapPx={4}>
        <Text size={16} weight={600}>
          {watch.name}
        </Text>
        <Text size={12.5} tone="secondary" role="status">
          {watchState(state)}
        </Text>
      </Stack>
      {watch.app && alone === 'no' && (
        <Stack gapPx={10}>
          <Text size={12.5} tone="secondary">
            Let the watch in as its own device, and it also works on the network of your home when
            this phone is not with you. You can remove it any time, like any other device.
          </Text>
          {asks && (
            <KgxTextField
              id="watch-code"
              label="Code"
              value={code}
              onChange={setCode}
              description="Somebody who runs this home sees it now in Haus."
            />
          )}
          <Row gapPx={8}>
            <KgxButton
              id="watch-alone"
              disabled={busy || (asks && !code.trim())}
              onPress={() => void invite()}
            >
              {asks ? 'Let the watch in' : 'Use without this phone'}
            </KgxButton>
          </Row>
        </Stack>
      )}
      {error && (
        <Text size={12.5} tone="critical" role="alert">
          {error}
        </Text>
      )}
    </Stack>
  );
}

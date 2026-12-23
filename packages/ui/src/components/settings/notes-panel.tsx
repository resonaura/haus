/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState, useSyncExternalStore } from 'react';
import { colorToken, corners, insets, pct, px, SolidMaterial } from '@kgx/ir';
import { KgxSwitch, Stack, Text } from '@kgx/ui';

export interface NotesState {
  /** `blocked`: the person wants them, and the settings of the phone do not let them through. */
  readonly notes: 'impossible' | 'off' | 'on' | 'blocked';
}

export interface NotesPort {
  readonly getSnapshot: () => NotesState;
  readonly subscribe: (listener: () => void) => () => void;
  setNotes(on: boolean): Promise<void>;
}

/** Whether this phone says something when there is danger at home. */
export function NotesPanel({ port }: { readonly port: NotesPort }) {
  const { notes } = useSyncExternalStore(port.subscribe, port.getSnapshot, port.getSnapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (notes === 'impossible') return null;
  const change = async (on: boolean) => {
    setBusy(true);
    setError('');
    try {
      await port.setNotes(on);
    } catch {
      setError('This could not be changed. Try again.');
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
      <KgxSwitch
        id="notes-danger"
        label="Notify me about smoke, gas and water"
        checked={notes !== 'off'}
        disabled={busy}
        onChange={(on) => void change(on)}
      />
      <Text size={12.5} tone="secondary">
        While Haus is closed, this phone looks at your home only now and then, when its system lets
        it. A notification can come late or not at all, so keep an alarm that makes a sound.
      </Text>
      {notes === 'blocked' && (
        <Text size={12.5} tone="critical" role="status">
          Notifications for Haus are off in the settings of this phone. Allow them there.
        </Text>
      )}
      {error && (
        <Text size={12.5} tone="critical" role="alert">
          {error}
        </Text>
      )}
    </Stack>
  );
}

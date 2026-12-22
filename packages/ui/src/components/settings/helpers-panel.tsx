/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState, useSyncExternalStore } from 'react';
import type {
  AssistHelperState,
  AssistHelpersPort,
  AssistRecord,
  AssistRefusal,
} from '@haus/core/assist';
import { colorToken, corners, insets, pct, px, SolidMaterial } from '@kgx/ir';
import { KgxButton, KgxSwitch, Row, Stack, Text } from '@kgx/ui';

const PAUSED: Partial<Record<AssistRefusal, string>> = {
  not_allowed: 'An administrator has not allowed it for this hub.',
  network_unsuitable: 'Paused: this device is not on the network of the home.',
  power_low: 'Paused: the battery is low or the device saves power.',
  too_many_helpers: 'Paused: the hub has enough helpers.',
  schema_unsupported: 'This app is newer than the hub. Update the hub to use it.',
  output_invalid: 'Paused: the hub did not take what this device sent.',
  output_too_large: 'Paused: the hub did not take what this device sent.',
};

/** What this device does for the hub right now, in a sentence. */
export function helperState({ enabled, doing, paused }: AssistHelperState): string {
  if (!enabled) return 'Off. The hub does everything by itself.';
  if (doing === 'working') return 'Looking for devices for the hub now.';
  if (paused) return PAUSED[paused] ?? 'Paused.';
  return doing === 'waiting' ? 'Ready to help while Haus is open.' : 'Connecting to the hub.';
}

function recordText({ outcome, helper, count = 0, reason }: AssistRecord): string {
  if (outcome === 'done')
    return `${helper ?? 'A device'} looked for devices and found ${count === 0 ? 'none' : count}`;
  if (outcome === 'refused') return 'The hub did not take what a device sent';
  return reason === 'timeout' || reason === 'released'
    ? 'A device stopped halfway, and the hub went on alone'
    : 'The hub looked for devices alone';
}

/**
 * Devices that help the hub with small work, such as hearing devices that it cannot hear from where
 * it runs. Off for everybody until an administrator allows it, and off on each device until its
 * person does.
 */
export function HelpersPanel({ port }: { readonly port: AssistHelpersPort }) {
  const state = useSyncExternalStore(port.subscribe, port.getSnapshot, port.getSnapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void port.refresh();
  }, [port]);
  const { status } = state;
  // Without a device that can help and without the right to decide there is nothing to do here.
  if (!state.supported || !status || !(state.able || status.manage)) return null;
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch {
      setError('The hub did not answer. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const last = status.recent[0];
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
          Helping the hub
        </Text>
        <Text size={12.5} tone="secondary">
          A phone or a computer can listen for new devices on your network when the hub cannot hear
          them. The hub checks what it is told and decides by itself.
        </Text>
      </Stack>
      {status.manage && (
        <KgxSwitch
          id="helpers-allowed"
          label="Let devices help this hub"
          checked={status.allowed}
          disabled={busy}
          onChange={(allowed) => void run(() => port.setAllowed(allowed))}
        />
      )}
      {state.able && (
        <Stack gapPx={4}>
          <KgxSwitch
            id="helpers-this-device"
            label="Help with this device"
            checked={state.enabled}
            disabled={busy}
            onChange={(enabled) => void run(() => port.setEnabled(enabled))}
          />
          <Text size={12} tone="secondary" role="status">
            {helperState(state)}
          </Text>
        </Stack>
      )}
      {status.helpers.map((helper) => (
        <Row
          key={helper.clientId}
          justify="between"
          gapPx={12}
          wrap
          style={{ layout: { width: pct(100) } }}
        >
          <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Text size={14} weight={600}>
              {helper.name}
            </Text>
            <Text size={12} tone="secondary">
              {helper.working ? 'Working now' : 'Ready'}
              {helper.done > 0
                ? ` · helped ${helper.done === 1 ? 'once' : `${helper.done} times`}`
                : ''}
            </Text>
          </Stack>
          {status.manage && (
            <KgxButton
              size="sm"
              variant="plain"
              disabled={busy}
              aria-label={`Stop ${helper.name} from helping`}
              onPress={() => void run(() => port.remove(helper.clientId))}
            >
              Stop
            </KgxButton>
          )}
        </Row>
      ))}
      {status.manage && status.allowed && status.stopped > 0 && (
        <Row justify="between" gapPx={12} wrap style={{ layout: { width: pct(100) } }}>
          <Text size={12.5} tone="secondary">
            {status.stopped === 1
              ? 'You stopped one device.'
              : `You stopped ${status.stopped} devices.`}
          </Text>
          <KgxButton
            id="helpers-allow-again"
            size="sm"
            variant="plain"
            disabled={busy}
            onPress={() => void run(() => port.setAllowed(true))}
          >
            Let them help again
          </KgxButton>
        </Row>
      )}
      {last && (
        <Text size={12} tone="secondary">
          {`Last time: ${recordText(last)}.`}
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

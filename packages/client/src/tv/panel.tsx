/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Snapshot } from '@haus/ha/types';
import type { DeviceControl, DeviceIntent } from '@haus/ha/view/home/actions';
import { RemoteButton, RemotePanel, RemoteSection, RemoteStepper, RemoteText } from '@kgx/ui';
import { colorToken } from '@kgx/ir';
import type { CameraQrEncoder } from '../camera/ports.js';
import type { HomeDevice } from '../home/model.js';
import {
  controlTarget,
  formatStep,
  simpleControls,
  type SimpleButton,
  type SimpleChoice,
  type SimpleStepper,
} from '@haus/ha/view/controls/simple';
import { GuardedAction } from './guarded.js';

/** Steps that come faster than this are one change. The hub gets the last of them. */
const TOGETHER_MS = 350;

/** Sends the last of a few quick changes, also when the panel closes before its time. */
export function useSettled(send: (intent: DeviceIntent, value: unknown) => void) {
  const latest = useRef(send);
  latest.current = send;
  const waiting = useRef(
    new Map<DeviceIntent, { timer: ReturnType<typeof setTimeout>; value: unknown }>(),
  );
  useEffect(() => {
    const open = waiting.current;
    return () => {
      for (const [intent, { timer, value }] of open) {
        clearTimeout(timer);
        latest.current(intent, value);
      }
      open.clear();
    };
  }, []);
  return useCallback((intent: DeviceIntent, value: unknown) => {
    clearTimeout(waiting.current.get(intent)?.timer);
    const timer = setTimeout(() => {
      waiting.current.delete(intent);
      latest.current(intent, value);
    }, TOGETHER_MS);
    waiting.current.set(intent, { timer, value });
  }, []);
}

function Choice({
  control,
  disabled,
  onChoose,
}: {
  readonly control: SimpleChoice;
  readonly disabled: boolean;
  readonly onChoose: (value: string) => void;
}) {
  return (
    <RemoteSection title={control.label}>
      {control.options.map((option) => (
        <RemoteButton
          key={option.value}
          id={`tv-control-${control.id}-${option.value}`}
          label={option.label}
          tone={option.value === control.value ? 'filled' : 'plain'}
          disabled={disabled}
          onPress={() => onChoose(option.value)}
        />
      ))}
    </RemoteSection>
  );
}

/** Everything a TV offers for one device. */
export function DevicePanel({
  device,
  room,
  snapshot,
  disabled,
  wish,
  home,
  route,
  encodeQr,
  onControl,
  onClose,
}: {
  readonly device: HomeDevice;
  readonly room?: string;
  readonly snapshot: Snapshot;
  readonly disabled: boolean;
  /** Begins with the question about this, because a card was pressed that must not do it. */
  readonly wish?: DeviceIntent;
  /** The home and the page, for going on with a phone. */
  readonly home?: string;
  readonly route: `room:${string}` | 'devices';
  readonly encodeQr?: CameraQrEncoder;
  readonly onControl: DeviceControl;
  readonly onClose: () => void;
}) {
  const controls = simpleControls(device, snapshot);
  const buttons = controls.filter((control): control is SimpleButton => control.kind === 'button');
  const [asking, setAsking] = useState(() => buttons.find((control) => control.intent === wish));
  const target = controlTarget(device);
  const settle = useSettled((intent, value) => onControl(target, intent, value));
  const press = (control: SimpleButton) =>
    control.guarded ? setAsking(control) : onControl(target, control.intent, control.value);

  if (asking)
    return (
      <GuardedAction
        action={asking}
        device={device}
        room={room}
        home={home}
        route={route}
        encodeQr={encodeQr}
        disabled={disabled}
        onConfirm={() => {
          onControl(target, asking.intent, asking.value);
          setAsking(undefined);
        }}
        onClose={() => (wish ? onClose() : setAsking(undefined))}
      />
    );
  return (
    <RemotePanel
      id="tv-device"
      title={device.name}
      detail={[room, device.pending ? 'Changing…' : device.state].filter(Boolean).join(' · ')}
      onClose={onClose}
    >
      {!device.available && (
        <RemoteText size={13} lines={3} color={colorToken('textSecondary')}>
          This device cannot be reached. What is shown may be out of date.
        </RemoteText>
      )}
      {buttons.length > 0 && (
        <RemoteSection>
          {buttons.map((control, index) => (
            <RemoteButton
              key={control.id}
              id={`tv-control-${control.id}`}
              label={control.label}
              tone={index === 0 && !control.guarded ? 'filled' : 'plain'}
              preferred={index === 0}
              disabled={disabled}
              onPress={() => press(control)}
            />
          ))}
        </RemoteSection>
      )}
      {controls
        .filter((control): control is SimpleStepper => control.kind === 'stepper')
        .map((control) => (
          <RemoteStepper
            key={control.id}
            id={`tv-control-${control.id}`}
            label={control.label}
            value={control.value}
            min={control.min}
            max={control.max}
            step={control.step}
            format={(value) => formatStep(control, value)}
            disabled={disabled}
            lessLabel={`Less, ${control.label}`}
            moreLabel={`More, ${control.label}`}
            onChange={(value) => settle(control.intent, control.send ? control.send(value) : value)}
          />
        ))}
      {controls
        .filter((control): control is SimpleChoice => control.kind === 'choice')
        .map((control) => (
          <Choice
            key={control.id}
            control={control}
            disabled={disabled}
            onChoose={(value) => onControl(target, control.intent, value)}
          />
        ))}
      <RemoteSection>
        <RemoteButton
          id="tv-device-close"
          label="Close"
          preferred={buttons.length === 0}
          onPress={onClose}
        />
      </RemoteSection>
    </RemotePanel>
  );
}

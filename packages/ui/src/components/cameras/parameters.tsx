/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import {
  LIGHT_COLOUR_PRESETS,
  hsvToRgb,
  type CameraControl,
  type CameraControlIntent,
} from '@haus/core/transport';
import { pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  HausButton,
  HausSlider,
  HausSwitch,
  Row,
  SelectInput,
  Stack,
  Text,
} from '../../primitives/index.js';
import { LightColorPanel } from '../devices/light-controls.js';
import { inkText, mutedText, surfaceCardStyle } from './settings-controls.js';

export type CameraControlAction = (
  id: string,
  intent: CameraControlIntent,
  value?: unknown,
) => void;

function CameraRange({
  id,
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  unit = '',
  unknown = false,
  disabled,
  onCommit,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  readonly unknown?: boolean;
  readonly disabled: boolean;
  readonly onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number>();
  useEffect(() => setDraft(undefined), [value]);
  const shown = draft ?? value;
  return (
    <HausSlider
      id={id}
      label={label}
      value={shown}
      min={min}
      max={max}
      step={step}
      valueLabel={unknown ? '—' : `${Number(shown.toFixed(3))}${unit}`}
      disabled={disabled}
      onChange={setDraft}
      onChangeEnd={(next) => {
        setDraft(undefined);
        if (next !== value) onCommit(next);
      }}
    />
  );
}

/** Typed controls stay identical in the camera drawer in every renderer. */
export function CameraParameterControl({
  item,
  pending = false,
  onAction,
}: {
  readonly item: CameraControl;
  readonly pending?: boolean;
  readonly onAction: CameraControlAction;
}) {
  const disabled = pending || item.disabled;
  const send = (intent: CameraControlIntent, value?: unknown) => {
    if (!disabled) onAction(item.id, intent, value);
  };
  if (item.kind === 'number')
    return (
      <CameraRange
        id={`camera-${item.id}`}
        label={item.label}
        value={item.value ?? item.min}
        unknown={item.value === undefined}
        min={item.min}
        max={item.max}
        step={item.step}
        unit={item.unit}
        disabled={disabled}
        onCommit={(value) => send('value', value)}
      />
    );
  if (item.kind === 'light')
    return (
      <Stack gapPx={10} style={{ layout: { width: pct(100), minWidth: px(0) } }}>
        <Row align="center" justify="between" gapPx={10} style={{ layout: { width: pct(100) } }}>
          <Text
            size={12}
            weight={500}
            style={{ ...inkText, layout: { minWidth: px(0), flexGrow: 1, flexShrink: 1 } }}
          >
            {item.label}
          </Text>
          <HausSwitch
            id={`camera-${item.id}`}
            aria-label={item.label}
            checked={item.checked}
            deviceAction={item.checked ? 'off' : 'on'}
            disabled={disabled || !item.canToggle}
            onChange={() => send('toggle')}
          />
        </Row>
        {item.brightness !== undefined && (
          <CameraRange
            id={`camera-${item.id}-brightness`}
            label="Brightness"
            value={item.brightness}
            unit="%"
            disabled={disabled}
            onCommit={(value) => send('brightness', value)}
          />
        )}
        <LightColorPanel
          idPrefix={`camera-${item.id}-color`}
          rgb={item.rgb}
          hue={item.hue}
          saturation={item.saturation}
          kelvin={item.kelvin}
          minKelvin={item.minKelvin}
          maxKelvin={item.maxKelvin}
          canColor={item.canColor}
          canTemperature={item.canTemperature}
          disabled={disabled}
          presets={LIGHT_COLOUR_PRESETS}
          onColorRgb={(rgb) => send('color', rgb)}
          onColorHsv={(hue, saturation) => send('color', hsvToRgb(hue, saturation))}
          onTemperature={(kelvin) => send('temperature', kelvin)}
        />
        {item.effects.length > 0 && (
          <SelectInput
            ariaLabel={`${item.label} effect`}
            value={item.effect ?? ''}
            options={item.effects.map((effect) => ({ value: effect, label: effect }))}
            disabled={disabled}
            onChange={(effect) => send('effect', effect)}
            style={{ layout: { width: pct(100), minWidth: px(0) }, typography: { size: 11.5 } }}
          />
        )}
      </Stack>
    );
  return (
    <Stack gapPx={6} style={{ layout: { width: pct(100), minWidth: px(0) } }}>
      <Row justify="between" align="center" gapPx={10} style={{ layout: { width: pct(100) } }}>
        <Text
          size={12}
          style={{ ...inkText, layout: { minWidth: px(0), flexGrow: 1, flexShrink: 1 } }}
        >
          {item.label}
        </Text>
        {item.kind === 'switch' ? (
          <HausSwitch
            id={`camera-${item.id}`}
            aria-label={item.label}
            checked={item.checked}
            deviceAction={item.checked ? 'off' : 'on'}
            disabled={disabled}
            onChange={() => send('toggle')}
          />
        ) : item.kind === 'button' ? (
          <HausButton
            size="sm"
            variant="secondary"
            disabled={disabled}
            onPress={() => send('press')}
          >
            Run
          </HausButton>
        ) : item.kind === 'readonly' ? (
          <Text size={12} style={{ ...mutedText, layout: { minWidth: px(0), flexShrink: 1 } }}>
            {item.valueText}
          </Text>
        ) : null}
      </Row>
      {item.kind === 'select' && (
        <SelectInput
          ariaLabel={item.label}
          value={item.valueText}
          disabled={disabled}
          options={item.options.map((option) => ({ value: option, label: option }))}
          onChange={(value) => send('select', value)}
          style={{
            layout: { width: pct(100), minWidth: px(0), height: px(30) },
            typography: { size: 11.5 },
          }}
        />
      )}
    </Stack>
  );
}

export function CameraRelatedControls({
  items,
  pending,
  onAction,
}: {
  readonly items: readonly CameraControl[];
  readonly pending?: boolean;
  readonly onAction: CameraControlAction;
}) {
  if (!items.length) return null;
  const lights = items.filter((item) => item.kind === 'light' && item.role === 'spotlight');
  const parameters = items.filter((item) => !lights.includes(item));
  return (
    <Stack gapPx={14}>
      {lights.map((item) => (
        <Stack
          key={item.id}
          gapPx={10}
          dataAttrs={{ 'data-camera-spotlight': true }}
          style={{
            ...surfaceCardStyle,
            ...(item.kind === 'light' && item.checked
              ? {
                  material: new SolidMaterial(rgba(255, 222, 153, 0.13)),
                  border: { width: 1, color: rgba(255, 222, 153, 0.28) },
                }
              : {}),
          }}
        >
          <CameraParameterControl item={item} pending={pending} onAction={onAction} />
        </Stack>
      ))}
      {parameters.length > 0 && (
        <Stack gapPx={14} style={surfaceCardStyle}>
          <Text size={13} weight={600} style={inkText}>
            On this device
          </Text>
          {parameters.map((item) => (
            <CameraParameterControl
              key={item.id}
              item={item}
              pending={pending}
              onAction={onAction}
            />
          ))}
        </Stack>
      )}
    </Stack>
  );
}

export function CameraMetadata({
  rows,
  id,
}: {
  readonly id?: string;
  readonly rows: readonly {
    readonly label: string;
    readonly value: string;
    readonly mono?: boolean;
  }[];
}) {
  return (
    <Stack id={id} gapPx={10} style={surfaceCardStyle}>
      <Text size={13} weight={600} style={inkText}>
        About this camera
      </Text>
      {rows.map((row) => (
        <Stack key={row.label} gapPx={3} style={{ layout: { width: pct(100), minWidth: px(0) } }}>
          <Text size={10.5} style={mutedText}>
            {row.label}
          </Text>
          <Text
            size={11.5}
            mono={row.mono}
            weight={500}
            style={{
              ...inkText,
              layout: { width: pct(100), minWidth: px(0), flexShrink: 1 },
              typography: { ...inkText.typography, whiteSpace: 'normal' },
            }}
          >
            {row.value}
          </Text>
        </Stack>
      ))}
    </Stack>
  );
}

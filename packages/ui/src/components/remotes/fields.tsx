/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import {
  placementOptionsAt,
  REMOTE_BUTTON_SHAPES,
  REMOTE_TONES,
  type PlacementOption,
  type RemoteButtonShape,
  type RemoteLayout,
  type RemoteTone,
} from '@haus/core/remote';
import { colorToken, corners, insets, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Box, HausButton, Pressable, Row, Stack, Text } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { remoteButtonCorners } from './keys.js';
import { remoteTonePalette } from './tone.js';

export function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <Stack gapPx={6}>
      <Text
        size={11}
        weight={600}
        tone="muted"
        style={{ typography: { uppercase: true, letterSpacing: 0.4 } }}
      >
        {label}
      </Text>
      {children}
    </Stack>
  );
}

export function Stepper({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onChange: (value: number) => void;
}) {
  return (
    <Row gapPx={8} justify="between" style={{ layout: { width: px(150) } }}>
      <Text size={12.5} tone="secondary">
        {label}
      </Text>
      <Row gapPx={6}>
        <HausButton
          id={`${id}-minus`}
          aria-label={`Decrease ${label}`}
          variant="secondary"
          size="sm"
          isIconOnly
          disabled={value <= min}
          onPress={() => onChange(value - 1)}
        >
          <UiIcon name="minus" size={13} />
        </HausButton>
        <Text
          size={13}
          weight={600}
          style={{
            layout: { minWidth: px(16) },
            typography: { align: 'center', tabularNums: true },
          }}
        >
          {value}
        </Text>
        <HausButton
          id={`${id}-plus`}
          aria-label={`Increase ${label}`}
          variant="secondary"
          size="sm"
          isIconOnly
          disabled={value >= max}
          onPress={() => onChange(value + 1)}
        >
          <UiIcon name="plus" size={13} />
        </HausButton>
      </Row>
    </Row>
  );
}

export function ToneSwatches({
  value,
  onChange,
}: {
  readonly value: RemoteTone;
  readonly onChange: (tone: RemoteTone) => void;
}) {
  return (
    <Row gapPx={8} wrap role="radiogroup" ariaLabel="Key colour">
      {REMOTE_TONES.map((tone) => {
        const palette = remoteTonePalette(tone);
        const active = tone === value;
        return (
          <Pressable
            key={tone}
            id={`remote-tone-${tone}`}
            role="radio"
            ariaChecked={active}
            ariaLabel={palette.label}
            style={{
              layout: {
                display: 'flex',
                direction: 'row',
                alignItems: 'center',
                gap: px(7),
                height: px(32),
                padding: { top: px(0), bottom: px(0), left: px(10), right: px(12) },
              },
              material: new SolidMaterial(active ? palette.fill : colorToken('controlFill')),
              border: {
                width: active ? 2 : 1,
                color: active ? palette.foreground : colorToken('border'),
              },
              corners: corners(16, 'round'),
              cursor: 'pointer',
            }}
            onActivate={() => onChange(tone)}
          >
            <Box
              ariaHidden
              style={{
                layout: { width: px(12), height: px(12) },
                material: new SolidMaterial(
                  tone === 'default' ? colorToken('textSecondary') : palette.foreground,
                ),
                corners: corners(6, 'round'),
              }}
            />
            <Text size={12} weight={500}>
              {palette.label}
            </Text>
          </Pressable>
        );
      })}
    </Row>
  );
}

const SHAPE_LABELS: Readonly<Record<RemoteButtonShape, string>> = {
  circle: 'Circle',
  squircle: 'Squircle',
  square: 'Square',
  arch: 'Top cap',
  cup: 'Bottom cap',
  leaf: 'Leaf',
};

export function ShapeSwatches({
  value,
  onChange,
}: {
  readonly value: RemoteButtonShape;
  readonly onChange: (shape: RemoteButtonShape) => void;
}) {
  return (
    <Row gapPx={8} wrap role="radiogroup" ariaLabel="Button shape">
      {REMOTE_BUTTON_SHAPES.map((shape) => {
        const active = shape === value;
        const label = SHAPE_LABELS[shape];
        return (
          <Pressable
            key={shape}
            id={`remote-shape-${shape}`}
            role="radio"
            ariaChecked={active}
            ariaLabel={label}
            style={{
              layout: {
                display: 'flex',
                direction: 'row',
                alignItems: 'center',
                gap: px(7),
                height: px(32),
                padding: { top: px(0), bottom: px(0), left: px(10), right: px(12) },
              },
              material: new SolidMaterial(
                active ? colorToken('accent', 0.16) : colorToken('controlFill'),
              ),
              border: {
                width: active ? 2 : 1,
                color: active ? colorToken('accent') : colorToken('border'),
              },
              corners: corners(10, 'superellipse', 1.4),
              cursor: 'pointer',
            }}
            onActivate={() => onChange(shape)}
          >
            <Box
              ariaHidden
              style={{
                layout: { width: px(14), height: px(14) },
                material: new SolidMaterial(
                  active ? colorToken('accent') : colorToken('textSecondary', 0.45),
                ),
                border: {
                  width: 1,
                  color: active ? colorToken('accent') : colorToken('border'),
                },
                corners: remoteButtonCorners(shape, 14, 14),
              }}
            />
            <Text size={12} weight={500}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </Row>
  );
}

export function RemotePlacementChooser({
  layout,
  slot,
  onCancel,
  onSelect,
}: {
  readonly layout: RemoteLayout;
  readonly slot: { readonly col: number; readonly row: number };
  readonly onCancel: () => void;
  readonly onSelect: (option: PlacementOption) => void;
}) {
  const options = placementOptionsAt(layout, slot.col, slot.row);
  return (
    <Stack gapPx={12}>
      <Row justify="between">
        <Text size={14} weight={600}>
          {`Add at col ${slot.col + 1}, row ${slot.row + 1}`}
        </Text>
        <HausButton id="remote-place-cancel" variant="ghost" size="sm" onPress={onCancel}>
          <UiIcon name="x" size={14} />
          <Text size={12}>Cancel</Text>
        </HausButton>
      </Row>
      <Text size={12} tone="muted">
        Choose what to place with its top-left corner in this cell.
      </Text>
      <Stack gapPx={8}>
        {options.map((option) => {
          const id =
            option.type === 'button' ? 'remote-add-button' : `remote-add-ring-${option.size}`;
          const label = option.fits
            ? option.label
            : `${option.label} (${option.reason ?? 'does not fit'})`;
          return (
            <Pressable
              key={id}
              id={id}
              ariaLabel={label}
              disabled={!option.fits}
              onActivate={() => onSelect(option)}
              style={{
                layout: {
                  display: 'flex',
                  direction: 'row',
                  alignItems: 'center',
                  gap: px(10),
                  padding: insets(10, 12),
                },
                material: new SolidMaterial(colorToken('controlFill')),
                border: { width: 1, color: colorToken('border') },
                corners: corners(11),
                opacity: option.fits ? 1 : 0.45,
                cursor: option.fits ? 'pointer' : 'not-allowed',
                ...(option.fits
                  ? {
                      states: {
                        hover: { material: new SolidMaterial(colorToken('controlFillHover')) },
                      },
                    }
                  : {}),
              }}
            >
              <UiIcon name={option.type === 'button' ? 'plus' : 'disc-3'} size={15} />
              <Text
                size={12.5}
                weight={option.fits ? 600 : 400}
                tone={option.fits ? 'primary' : 'muted'}
                style={{ layout: { flexGrow: 1, minWidth: px(0) } }}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </Stack>
    </Stack>
  );
}

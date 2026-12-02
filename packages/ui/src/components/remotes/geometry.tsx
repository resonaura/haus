/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { REMOTE_LIMITS, type RemoteItem } from '@haus/core/remote';
import { HausButton, Row, Stack, Text } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { Stepper } from './fields.js';

/** Grid nudge, tap-to-move toggle, and size steppers for the currently selected button or ring. */
export function RemoteItemGeometry({
  item,
  moving = false,
  onNudge,
  onResize,
  onToggleMove,
}: {
  readonly item: RemoteItem;
  readonly moving?: boolean;
  readonly onNudge: (dc: number, dr: number) => void;
  readonly onResize: (colSpan: number, rowSpan: number) => void;
  readonly onToggleMove?: () => void;
}) {
  return (
    <Row gapPx={14} wrap align="start">
      <Stack gapPx={4}>
        <Row gapPx={4} justify="center">
          <ArrowButton name="chevron-up" label="Move up" onPress={() => onNudge(0, -1)} />
        </Row>
        <Row gapPx={4}>
          <ArrowButton name="chevron-left" label="Move left" onPress={() => onNudge(-1, 0)} />
          <ArrowButton name="chevron-down" label="Move down" onPress={() => onNudge(0, 1)} />
          <ArrowButton name="chevron-right" label="Move right" onPress={() => onNudge(1, 0)} />
        </Row>
        {onToggleMove && (
          <HausButton
            id="remote-item-move"
            variant={moving ? 'primary' : 'secondary'}
            size="sm"
            onPress={onToggleMove}
          >
            <Text size={11.5}>{moving ? 'Tap + cell…' : 'Move to +'}</Text>
          </HausButton>
        )}
      </Stack>
      <Stack gapPx={6}>
        {item.type === 'ring' ? (
          <Stepper
            id="remote-item-size"
            label="Diameter"
            value={item.size}
            min={REMOTE_LIMITS.minRing}
            max={REMOTE_LIMITS.maxRing}
            onChange={(size) => onResize(size, size)}
          />
        ) : (
          <>
            <Stepper
              id="remote-item-width"
              label="Width"
              value={item.colSpan}
              min={1}
              max={REMOTE_LIMITS.maxSpan}
              onChange={(value) => onResize(value, item.rowSpan)}
            />
            <Stepper
              id="remote-item-height"
              label="Height"
              value={item.rowSpan}
              min={1}
              max={REMOTE_LIMITS.maxSpan}
              onChange={(value) => onResize(item.colSpan, value)}
            />
          </>
        )}
      </Stack>
    </Row>
  );
}

function ArrowButton({
  name,
  label,
  onPress,
}: {
  readonly name: 'chevron-up' | 'chevron-down' | 'chevron-left' | 'chevron-right';
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <HausButton
      aria-label={label}
      title={label}
      variant="secondary"
      size="sm"
      isIconOnly
      onPress={onPress}
    >
      <UiIcon name={name} size={14} />
    </HausButton>
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { RING_DIRECTIONS, type RemoteRingItem, type RingDirection } from '@haus/core/remote';
import { colorToken, corners, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { GlassRim } from '../../primitives/glass-rim.js';
import { Box } from '../../primitives/index.js';
import { keyAccessibleName, RemoteKeyFace } from './keys.js';

const DIRECTION_NAMES: Readonly<Record<RingDirection, string>> = {
  up: 'Up',
  right: 'Right',
  down: 'Down',
  left: 'Left',
  center: 'OK',
};

const FALLBACK_ICON: Readonly<Record<RingDirection, string | undefined>> = {
  up: 'chevron-up',
  right: 'chevron-right',
  down: 'chevron-down',
  left: 'chevron-left',
  center: 'circle',
};

/** Pad centres as fractions of the ring diameter; arrows sit on the rim, OK in the middle. */
function placement(direction: RingDirection, diameter: number) {
  // Arrow pads end at 30% of the diameter and the OK pad starts at 33%, so they never touch.
  const arrow = Math.round(diameter * 0.24);
  const center = Math.round(diameter * 0.34);
  const edge = Math.round(diameter * 0.06);
  const mid = (diameter - arrow) / 2;
  switch (direction) {
    case 'up':
      return { size: arrow, x: mid, y: edge };
    case 'down':
      return { size: arrow, x: mid, y: diameter - arrow - edge };
    case 'left':
      return { size: arrow, x: edge, y: mid };
    case 'right':
      return { size: arrow, x: diameter - arrow - edge, y: mid };
    case 'center':
      return { size: center, x: (diameter - center) / 2, y: (diameter - center) / 2 };
  }
}

export function RemoteRing({
  item,
  diameter,
  selectedDirection,
  flashingDirections,
  disabled = false,
  onPress,
}: {
  readonly item: RemoteRingItem;
  readonly diameter: number;
  readonly selectedDirection?: RingDirection | null;
  readonly flashingDirections?: ReadonlySet<RingDirection>;
  readonly disabled?: boolean;
  readonly onPress: (direction: RingDirection) => void;
}) {
  return (
    <Box
      dataKind="remote-ring"
      dataAttrs={{ 'data-haus-glass-rim': 'managed' }}
      role="group"
      ariaLabel="Navigation ring"
      style={{
        layout: {
          position: 'relative',
          width: px(diameter),
          height: px(diameter),
          flexShrink: 0,
          overflow: 'hidden',
        },
        material: new SolidMaterial(colorToken('surfaceElevated')),
        border: { width: 1, color: colorToken('border') },
        corners: corners(diameter / 2, 'round'),
      }}
    >
      {RING_DIRECTIONS.map((direction) => {
        const spot = placement(direction, diameter);
        const key = item.keys[direction];
        return (
          <Box
            key={direction}
            style={{
              layout: {
                position: 'absolute',
                inset: { top: px(spot.y), left: px(spot.x) },
                width: px(spot.size),
                height: px(spot.size),
              },
            }}
          >
            <RemoteKeyFace
              id={`remote-${item.id}-${direction}`}
              keyDef={key}
              width={spot.size}
              height={spot.size}
              shape="circle"
              bare={direction !== 'center'}
              fallbackIcon={FALLBACK_ICON[direction]}
              selected={selectedDirection === direction}
              flashing={flashingDirections?.has(direction) ?? false}
              disabled={disabled}
              ariaLabel={keyAccessibleName(key, DIRECTION_NAMES[direction])}
              onPress={() => onPress(direction)}
            />
          </Box>
        );
      })}
      <GlassRim preset="circle" radiusPx={Math.max(8, diameter / 2 - 1)} opacity={0.54} />
    </Box>
  );
}

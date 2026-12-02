/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  itemAt,
  itemSpan,
  keysForSignal,
  sameKeyRef,
  type RemoteItem,
  type RemoteKeyRef,
  type RemoteLayout,
  type RingDirection,
} from '@haus/core/remote';
import { colorToken, corners, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Box, Pressable } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { keyAccessibleName, RemoteKeyFace } from './keys.js';
import { RemoteRing } from './ring.js';

export interface RemoteCanvasProps {
  readonly layout: RemoteLayout;
  /** `view` keeps the full grid with empty cells open; `edit` shows interactive `+` slots. */
  readonly mode: 'view' | 'edit';
  readonly cell?: number;
  readonly gap?: number;
  readonly selected?: RemoteKeyRef | null;
  readonly selectedSlot?: { readonly col: number; readonly row: number } | null;
  /** Canonical code just received from a physical remote; matching keys light up. */
  readonly flashSignal?: string | null;
  readonly flashRef?: RemoteKeyRef | null;
  readonly disabled?: boolean;
  readonly onKey: (ref: RemoteKeyRef) => void;
  readonly onEmptyCell?: (col: number, row: number) => void;
}

const span = (count: number, cell: number, gap: number) => count * cell + (count - 1) * gap;

function itemLabel(item: RemoteItem): string {
  return item.type === 'ring' ? 'Navigation ring' : item.key.label || 'Button';
}

export function RemoteCanvas({
  layout,
  mode,
  cell = 64,
  gap = 10,
  selected = null,
  selectedSlot = null,
  flashSignal = null,
  flashRef = null,
  disabled = false,
  onKey,
  onEmptyCell,
}: RemoteCanvasProps) {
  const shown = layout;
  const width = span(shown.columns, cell, gap);
  const height = span(shown.rows, cell, gap);
  const dotSize = cell < 30 ? 2 : 4;
  const flashing = flashSignal ? keysForSignal(shown, flashSignal).map((entry) => entry.ref) : [];
  const isFlashing = (ref: RemoteKeyRef) =>
    sameKeyRef(flashRef, ref) || flashing.some((candidate) => sameKeyRef(candidate, ref));

  const slots: { col: number; row: number }[] = [];
  for (let row = 0; row < shown.rows; row++) {
    for (let col = 0; col < shown.columns; col++) {
      if (!itemAt(shown, col, row)) slots.push({ col, row });
    }
  }

  return (
    <Box
      dataKind="remote-canvas"
      role="group"
      ariaLabel={`${layout.name} layout`}
      style={{
        layout: { position: 'relative', width: px(width), height: px(height), flexShrink: 0 },
      }}
    >
      {slots.map(({ col, row }) => {
        const slotActive = selectedSlot?.col === col && selectedSlot?.row === row;
        return (
          <Box
            key={`slot-${col}-${row}`}
            style={{
              layout: {
                position: 'absolute',
                inset: { top: px(row * (cell + gap)), left: px(col * (cell + gap)) },
                width: px(cell),
                height: px(cell),
                ...(mode === 'view' ? { alignItems: 'center', justifyContent: 'center' } : {}),
              },
            }}
          >
            {mode === 'edit' ? (
              <Pressable
                id={`remote-slot-${col}-${row}`}
                ariaLabel={`Empty cell column ${col + 1}, row ${row + 1}`}
                ariaPressed={slotActive}
                disabled={disabled}
                style={{
                  layout: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: px(cell),
                    height: px(cell),
                  },
                  material: new SolidMaterial(
                    slotActive ? colorToken('accent', 0.22) : colorToken('soft', 0.35),
                  ),
                  border: {
                    width: 1,
                    color: slotActive ? colorToken('accent') : colorToken('borderSubtle'),
                  },
                  corners: corners(Math.min(cell / 2, 28), 'round'),
                  cursor: 'pointer',
                  states: {
                    hover: {
                      material: new SolidMaterial(colorToken('accent', 0.14)),
                      border: { width: 1, color: colorToken('accent', 0.6) },
                    },
                  },
                }}
                onActivate={() => onEmptyCell?.(col, row)}
              >
                <UiIcon name="plus" size={14} color="currentColor" />
              </Pressable>
            ) : (
              <Box
                ariaHidden
                style={{
                  layout: { width: px(dotSize), height: px(dotSize) },
                  material: new SolidMaterial(colorToken('textMuted', 0.2)),
                  corners: corners(dotSize / 2, 'round'),
                }}
              />
            )}
          </Box>
        );
      })}

      {shown.items.map((item) => {
        const size = itemSpan(item);
        const w = span(size.colSpan, cell, gap);
        const h = span(size.rowSpan, cell, gap);
        return (
          <Box
            key={item.id}
            style={{
              layout: {
                position: 'absolute',
                inset: { top: px(item.row * (cell + gap)), left: px(item.col * (cell + gap)) },
                width: px(w),
                height: px(h),
              },
            }}
          >
            {item.type === 'ring' ? (
              <RemoteRing
                item={item}
                diameter={w}
                selectedDirection={
                  selected?.itemId === item.id ? (selected.direction ?? null) : null
                }
                flashingDirections={
                  new Set(
                    (['up', 'right', 'down', 'left', 'center'] as const).filter((direction) =>
                      isFlashing({ itemId: item.id, direction }),
                    ) as RingDirection[],
                  )
                }
                onPress={(direction) => onKey({ itemId: item.id, direction })}
              />
            ) : (
              <RemoteKeyFace
                id={`remote-${item.id}`}
                keyDef={item.key}
                width={w}
                height={h}
                shape={item.shape}
                selected={sameKeyRef(selected, { itemId: item.id })}
                flashing={isFlashing({ itemId: item.id })}
                disabled={disabled}
                ariaLabel={keyAccessibleName(item.key, itemLabel(item))}
                onPress={() => onKey({ itemId: item.id })}
              />
            )}
          </Box>
        );
      })}
    </Box>
  );
}

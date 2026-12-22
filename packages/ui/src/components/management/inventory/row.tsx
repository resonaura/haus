/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { InventoryDeviceStatus } from '@haus/core/transport';
import { colorToken, corners, insets, pct, px, rgba, SolidMaterial } from '@kgx/ir';
import { Box, KgxButton, Pressable, Row, Stack, Text } from '@kgx/ui';
import { DeviceBrandIcon, type DeviceBrandIconInput } from '../../brand/index.js';
import { UiIcon } from '../../icon.js';
import { DEVICE_ICONS, type UiIconName } from '../../icons.js';

export interface PortableInventoryRowItem {
  readonly id: string;
  readonly hausId: string;
  readonly name: string;
  readonly detail: string;
  readonly roomName: string;
  readonly category: string;
  readonly status: InventoryDeviceStatus;
  readonly statusLabel: string;
  readonly activeEntityCount: number;
  readonly entityCount: number;
  readonly selected: boolean;
  readonly deviceIcon?: DeviceBrandIconInput;
}

const isDeviceCategory = (value: string): value is keyof typeof DEVICE_ICONS =>
  Object.hasOwn(DEVICE_ICONS, value);

function categoryIcon(category: string): UiIconName {
  return isDeviceCategory(category) ? DEVICE_ICONS[category] : 'layout-grid';
}

function statusColors(status: InventoryDeviceStatus) {
  if (status === 'available') {
    return {
      dot: rgba(52, 211, 153, 1),
      bg: rgba(52, 211, 153, 0.12),
      border: rgba(52, 211, 153, 0.28),
    };
  }
  if (status === 'unavailable' || status === 'unknown') {
    return {
      dot: rgba(251, 191, 36, 1),
      bg: rgba(251, 191, 36, 0.12),
      border: rgba(251, 191, 36, 0.28),
    };
  }
  return { dot: colorToken('textMuted'), bg: colorToken('surface'), border: colorToken('border') };
}

/** Column names; a narrow list says the same things inside each row. */
export function InventoryHeader() {
  return (
    <Row
      align="center"
      gapPx={14}
      style={{
        layout: { width: pct(100), padding: insets(10, 16) },
        material: new SolidMaterial(colorToken('surface')),
      }}
    >
      <Text
        size={9.5}
        weight={600}
        tone="muted"
        style={{ layout: { flexGrow: 2.3, flexShrink: 1, width: px(0) } }}
      >
        DEVICE
      </Text>
      <Text
        size={9.5}
        weight={600}
        tone="muted"
        style={{ layout: { flexGrow: 1, flexShrink: 1, width: px(0) } }}
      >
        ROOM
      </Text>
      <Text
        size={9.5}
        weight={600}
        tone="muted"
        style={{ layout: { flexGrow: 1.15, flexShrink: 1, width: px(0) } }}
      >
        DATA STATUS
      </Text>
      <Text
        size={9.5}
        weight={600}
        tone="muted"
        style={{ layout: { width: px(64), flexShrink: 0 } }}
      >
        ENTITIES
      </Text>
      <Box style={{ layout: { width: px(32), flexShrink: 0 } }} />
    </Row>
  );
}

function StatusPill({ item }: { readonly item: PortableInventoryRowItem }) {
  const pill = statusColors(item.status);
  return (
    <Row
      align="center"
      gapPx={6}
      style={{
        layout: { padding: insets(3, 8) },
        material: new SolidMaterial(pill.bg),
        border: { width: 1, color: pill.border },
        corners: corners(999),
      }}
    >
      <Box
        style={{
          layout: { width: px(6), height: px(6) },
          material: new SolidMaterial(pill.dot),
          corners: corners(999),
        }}
      />
      <Text size={10.5} weight={500}>
        {item.statusLabel}
      </Text>
    </Row>
  );
}

export function InventoryRow({
  item,
  narrow,
  selecting,
  onToggle,
  onOpen,
  onManage,
}: {
  readonly item: PortableInventoryRowItem;
  readonly narrow: boolean;
  readonly selecting: boolean;
  readonly onToggle: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onManage: (id: string) => void;
}) {
  return (
    <Row
      id={`inventory-row-${item.id}`}
      align="center"
      gapPx={14}
      style={{
        layout: { width: pct(100), minHeight: px(72), padding: insets(12, 16) },
        material: new SolidMaterial(item.selected ? colorToken('surfaceActive') : rgba(0, 0, 0, 0)),
        border: { width: 1, color: colorToken('borderSubtle') },
      }}
    >
      <Pressable
        id={`inventory-open-${item.id}`}
        onActivate={() => (selecting ? onToggle(item.id) : onOpen(item.id))}
        style={{
          layout: {
            flexGrow: 2.3,
            flexShrink: 1,
            width: px(0),
            minWidth: px(0),
            direction: 'row',
            alignItems: 'center',
            gap: px(12),
          },
        }}
      >
        {selecting && (
          <Box
            style={{
              layout: {
                width: px(18),
                height: px(18),
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              },
              material: new SolidMaterial(
                item.selected ? colorToken('accent') : colorToken('surface'),
              ),
              border: {
                width: 1,
                color: item.selected ? colorToken('accent') : colorToken('border'),
              },
              corners: corners(5),
            }}
          >
            {item.selected && <UiIcon name="check" size={12} color="#101010" />}
          </Box>
        )}
        <Box
          style={{
            layout: {
              width: px(36),
              height: px(36),
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            },
            material: new SolidMaterial(colorToken('surface')),
            corners: corners(10),
          }}
        >
          {item.deviceIcon ? (
            <DeviceBrandIcon
              device={item.deviceIcon}
              size={19}
              fallbackIconName={categoryIcon(item.category)}
            />
          ) : (
            <UiIcon name={categoryIcon(item.category)} size={19} />
          )}
        </Box>
        <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
          <Text size={13} weight={600} style={{ typography: { maxLines: 1 } }}>
            {item.name}
          </Text>
          <Text size={10.5} tone="muted" style={{ typography: { maxLines: 1 } }}>
            {item.detail || 'Connected device'}
          </Text>
          {narrow ? (
            <Row gapPx={8} align="center" wrap style={{ layout: { margin: insets(5, 0, 0, 0) } }}>
              <StatusPill item={item} />
              <Text size={11} tone="muted">
                {`${item.roomName} · ${item.activeEntityCount} / ${item.entityCount}`}
              </Text>
            </Row>
          ) : (
            <Text size={10} mono tone="muted" style={{ typography: { maxLines: 1 } }}>
              {item.hausId}
            </Text>
          )}
        </Stack>
      </Pressable>

      {!narrow && (
        <>
          <Text
            size={12}
            tone="muted"
            style={{
              layout: { flexGrow: 1, flexShrink: 1, width: px(0) },
              typography: { maxLines: 1 },
            }}
          >
            {item.roomName}
          </Text>

          <Box
            style={{
              layout: { flexGrow: 1.15, flexShrink: 1, width: px(0), alignItems: 'start' },
            }}
          >
            <StatusPill item={item} />
          </Box>

          <Text size={12} mono tone="muted" style={{ layout: { width: px(64), flexShrink: 0 } }}>
            {`${item.activeEntityCount} / ${item.entityCount}`}
          </Text>
        </>
      )}

      <KgxButton
        id={`inventory-manage-${item.id}`}
        isIconOnly
        variant="plain"
        size="sm"
        aria-label={`Manage ${item.name}`}
        onPress={() => onManage(item.id)}
      >
        <UiIcon name="more-horizontal" size={16} />
      </KgxButton>
    </Row>
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { InventoryFilterId } from '@haus/core/transport';
import { colorToken, corners, insets, pct, px } from '@kgx/ir';
import { SolidMaterial } from '@kgx/ir';
import {
  Box,
  KgxButton,
  KgxSelect,
  Heading,
  Pressable,
  Row,
  Stack,
  Text,
  TextInput,
  useNarrow,
} from '@kgx/ui';
import { UiIcon } from '../icon.js';
import { ManagementFilterBar } from '../brand/index.js';
import { InventoryHeader, InventoryRow, type PortableInventoryRowItem } from './inventory/row.js';

export type { PortableInventoryRowItem } from './inventory/row.js';

export interface PortableInventoryFilterTab {
  readonly id: InventoryFilterId;
  readonly label: string;
  readonly count: number;
}

export function DeviceInventoryView({
  totalCount,
  liveEntityCount,
  query,
  area,
  areaOptions,
  filters,
  activeFilter,
  items,
  canManage,
  selecting,
  selectedCount,
  onQueryChange,
  onAreaChange,
  onFilterChange,
  onToggleSelecting,
  onSelectAll,
  onMoveSelected,
  onToggleItem,
  onOpenItem,
  onManageItem,
  onClearFilters,
  onAddDevice,
}: {
  readonly totalCount: number;
  readonly liveEntityCount: number;
  readonly query: string;
  readonly area: string;
  readonly areaOptions: readonly { readonly value: string; readonly label: string }[];
  readonly filters: readonly PortableInventoryFilterTab[];
  readonly activeFilter: InventoryFilterId;
  readonly items: readonly PortableInventoryRowItem[];
  readonly canManage: boolean;
  readonly selecting: boolean;
  readonly selectedCount: number;
  readonly onQueryChange: (value: string) => void;
  readonly onAreaChange: (value: string) => void;
  readonly onFilterChange: (id: InventoryFilterId) => void;
  readonly onToggleSelecting: () => void;
  readonly onSelectAll: () => void;
  readonly onMoveSelected: () => void;
  readonly onToggleItem: (id: string) => void;
  readonly onOpenItem: (id: string) => void;
  readonly onManageItem: (id: string) => void;
  readonly onClearFilters: () => void;
  readonly onAddDevice?: () => void;
}) {
  const narrow = useNarrow(620);
  return (
    <Stack gapPx={16} style={{ layout: { width: pct(100) } }}>
      <Row align="center" justify="between" gapPx={16} wrap style={{ layout: { width: pct(100) } }}>
        <Row align="center" gapPx={20} wrap>
          <Row align="center" gapPx={8}>
            <UiIcon name="server" size={18} />
            <Text size={18} weight={600}>
              {String(totalCount)}
            </Text>
            <Text size={12} tone="muted">
              registered devices
            </Text>
          </Row>
          <Row align="center" gapPx={8}>
            <UiIcon name="radio" size={17} />
            <Text size={18} weight={600}>
              {String(liveEntityCount)}
            </Text>
            <Text size={12} tone="muted">
              live entities
            </Text>
          </Row>
        </Row>
        <Text size={11} tone="muted">
          Includes hidden, disabled and diagnostic devices
        </Text>
      </Row>

      <Row align="center" gapPx={10} wrap style={{ layout: { width: pct(100) } }}>
        <Row
          align="center"
          gapPx={8}
          style={{
            layout: { flexGrow: 1, minWidth: px(200), minHeight: px(38), padding: insets(0, 12) },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            border: { width: 1, color: colorToken('border') },
            corners: corners(12),
          }}
        >
          <UiIcon name="search" size={16} />
          <TextInput
            id="inventory-search"
            ariaLabel="Search all devices"
            placeholder="Search name, brand or model"
            value={query}
            onChange={onQueryChange}
            style={{
              layout: { flexGrow: 1, minWidth: px(0), height: px(34) },
              typography: { size: 13, color: colorToken('textPrimary') },
            }}
          />
          {query && (
            <Pressable
              id="inventory-clear-search"
              ariaLabel="Clear device search"
              onActivate={() => onQueryChange('')}
            >
              <UiIcon name="x" size={15} />
            </Pressable>
          )}
        </Row>
        <Box style={{ layout: { width: px(185), flexShrink: 0 } }}>
          <KgxSelect
            id="inventory-room-filter"
            aria-label="Filter devices by room"
            value={area}
            options={areaOptions}
            onChange={onAreaChange}
          />
        </Box>
      </Row>

      {canManage && (
        <Row align="center" gapPx={10} wrap>
          <KgxButton
            id="inventory-toggle-select"
            variant="plain"
            size="sm"
            onPress={onToggleSelecting}
          >
            <UiIcon name="check-square" size={15} />
            <Text size={12.5}>{selecting ? 'Cancel selection' : 'Select devices'}</Text>
          </KgxButton>
          {selecting && (
            <>
              <KgxButton
                id="inventory-select-all"
                variant="plain"
                size="sm"
                disabled={!items.length}
                onPress={onSelectAll}
              >
                <Text size={12.5}>Select all shown</Text>
              </KgxButton>
              <Text size={12} tone="muted">
                {`${selectedCount} selected`}
              </Text>
              <KgxButton
                id="inventory-move-selected"
                variant="plain"
                size="sm"
                disabled={selectedCount === 0}
                onPress={onMoveSelected}
              >
                <UiIcon name="move-right" size={15} />
                <Text size={12.5}>Move to room</Text>
              </KgxButton>
            </>
          )}
        </Row>
      )}

      <ManagementFilterBar
        idPrefix="inventory-filter"
        tabs={filters}
        activeId={activeFilter}
        onChange={onFilterChange}
      />

      <Stack
        gapPx={0}
        style={{
          layout: { width: pct(100), overflow: 'hidden' },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('border') },
          corners: corners(15),
        }}
      >
        {!narrow && <InventoryHeader />}
        {items.map((item) => (
          <InventoryRow
            key={item.id}
            item={item}
            narrow={narrow}
            selecting={selecting}
            onToggle={onToggleItem}
            onOpen={onOpenItem}
            onManage={onManageItem}
          />
        ))}

        {!items.length && (
          <Stack
            align="center"
            gapPx={8}
            style={{ layout: { width: pct(100), padding: insets(32, 20) } }}
          >
            <UiIcon name="search" size={26} />
            <Heading level={3} size={16} weight={600}>
              No devices match
            </Heading>
            <Text size={12.5} tone="muted">
              Try another name, room or filter.
            </Text>
            <KgxButton
              id="inventory-clear-filters"
              variant="plain"
              size="sm"
              onPress={onClearFilters}
            >
              <Text size={12}>Clear filters</Text>
            </KgxButton>
          </Stack>
        )}
      </Stack>

      <Row align="center" justify="between" gapPx={10} wrap>
        <Text size={11.5} tone="muted">
          {`${items.length} of ${totalCount} devices · Live entities / registered entities`}
        </Text>
        {onAddDevice && (
          <KgxButton id="inventory-add-device" variant="plain" size="sm" onPress={onAddDevice}>
            <UiIcon name="plus" size={14} />
            <Text size={12}>Add a device</Text>
          </KgxButton>
        )}
      </Row>
    </Stack>
  );
}

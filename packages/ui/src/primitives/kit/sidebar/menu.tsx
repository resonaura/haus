/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, insets, pct, px, transparentColor } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import type { UiStyleSpec } from '../../../ir/node.js';
import { composeStyles } from '../../../styles/sheet.js';
import { Box, Pressable, Text } from '../../elements.js';
import { useControllable } from '../controllable.js';
import { SidebarWithinContext } from './context.js';
import type { SidebarDisclosureState, SidebarPartProps, SidebarSectionProps } from './parts.js';

const ItemDisclosureContext = React.createContext<SidebarDisclosureState | null>(null);

export function SidebarMenu({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement {
  return (
    <Box
      id={id}
      semantic="list"
      className={className}
      style={composeStyles(
        {
          layout: {
            display: 'flex',
            direction: 'column',
            gap: px(2),
            padding: insets(0),
            margin: insets(0),
          },
        },
        style,
      )}
    >
      {children}
    </Box>
  );
}

export function SidebarMenuItem({
  id,
  collapsible = false,
  defaultOpen = true,
  open: controlled,
  className,
  style,
  onOpenChange,
  children,
}: SidebarSectionProps): React.ReactElement {
  const [open, setOpen] = useControllable(controlled, defaultOpen, onOpenChange);
  const state = React.useMemo<SidebarDisclosureState>(
    () => ({
      collapsible,
      open: open || !collapsible,
      toggle: (to = !open) => {
        if (collapsible && to !== open) setOpen(to);
      },
    }),
    [collapsible, open, setOpen],
  );
  return (
    <ItemDisclosureContext.Provider value={state}>
      <Box
        id={id}
        semantic="listitem"
        className={className}
        style={composeStyles(
          { layout: { position: 'relative', display: 'flex', direction: 'column' } },
          style,
        )}
      >
        {children}
      </Box>
    </ItemDisclosureContext.Provider>
  );
}

export interface SidebarMenuButtonProps {
  readonly id?: string;
  readonly value?: string;
  readonly isActive?: boolean;
  readonly size?: 'sm' | 'default' | 'lg';
  readonly tooltip?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onClick?: () => void;
  readonly children?: React.ReactNode;
}

export function SidebarMenuButton({
  id,
  value,
  isActive,
  size = 'default',
  tooltip,
  disabled = false,
  className,
  style,
  onClick,
  children,
}: SidebarMenuButtonProps): React.ReactElement {
  const within = React.useContext(SidebarWithinContext);
  const item = React.useContext(ItemDisclosureContext);
  const active = isActive ?? (value !== undefined && value === within.value);
  const heightPx = size === 'sm' ? 28 : size === 'lg' ? 46 : 34;

  return (
    <Pressable
      id={id}
      ariaCurrent={active ? 'page' : undefined}
      ariaExpanded={item?.collapsible ? item.open : undefined}
      title={within.iconsOnly ? tooltip : undefined}
      disabled={disabled}
      className={className}
      onActivate={() => {
        onClick?.();
        if (value !== undefined) within.select(value);
        else if (item?.collapsible && !within.iconsOnly) item.toggle();
      }}
      style={composeStyles(
        {
          layout: {
            display: 'flex',
            direction: 'row',
            alignItems: 'center',
            gap: px(10),
            width: pct(100),
            minHeight: px(heightPx),
            padding: within.iconsOnly ? insets(6) : insets(6, 10),
            justifyContent: within.iconsOnly ? 'center' : 'start',
          },
          material: new SolidMaterial(active ? colorToken('selectionHighlight') : transparentColor),
          corners: corners(12, 'superellipse', 1.4),
          border: { width: 0, style: 'none', color: transparentColor },
          typography: { size: 13.5, weight: active ? 600 : 500, color: colorToken('textPrimary') },
          cursor: disabled ? 'default' : 'pointer',
          states: disabled
            ? undefined
            : { hover: { material: new SolidMaterial(colorToken('glassWithin')) } },
        },
        style,
      )}
    >
      {children}
    </Pressable>
  );
}

export function SidebarMenuBadge({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement | null {
  const { iconsOnly } = React.useContext(SidebarWithinContext);
  if (iconsOnly) return null;
  return (
    <Box
      id={id}
      className={className}
      style={composeStyles(
        {
          layout: { position: 'absolute', inset: { top: px(8), right: px(10) } },
          pointerEvents: 'none',
        },
        style,
      )}
    >
      <Text size={11.5} weight={600} tone="muted" mono>
        {children}
      </Text>
    </Box>
  );
}

export function SidebarMenuAction({
  id,
  'aria-label': ariaLabel,
  className,
  style,
  onClick,
  children,
}: SidebarPartProps & {
  readonly 'aria-label'?: string;
  readonly showOnHover?: boolean;
  readonly onClick?: () => void;
}): React.ReactElement | null {
  const { iconsOnly } = React.useContext(SidebarWithinContext);
  if (iconsOnly) return null;
  return (
    <Pressable
      id={id}
      ariaLabel={ariaLabel}
      className={className}
      onActivate={onClick}
      style={composeStyles(
        {
          layout: {
            position: 'absolute',
            inset: { top: px(5), right: px(6) },
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: px(24),
            height: px(24),
            padding: insets(0),
          },
          material: new SolidMaterial(transparentColor),
          corners: corners(8, 'superellipse', 1.4),
          border: { width: 0, style: 'none', color: transparentColor },
          cursor: 'pointer',
        },
        style,
      )}
    >
      {children}
    </Pressable>
  );
}

export function SidebarMenuSub({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement | null {
  const item = React.useContext(ItemDisclosureContext);
  const { iconsOnly } = React.useContext(SidebarWithinContext);
  if (iconsOnly || (item && !item.open)) return null;
  return (
    <Box
      id={id}
      semantic="list"
      className={className}
      style={composeStyles(
        {
          layout: {
            display: 'flex',
            direction: 'column',
            gap: px(2),
            margin: insets(2, 0, 2, 18),
            padding: insets(0, 0, 0, 10),
          },
          border: { width: 1, style: 'solid', color: colorToken('separator') },
        },
        style,
      )}
    >
      {children}
    </Box>
  );
}

export function SidebarMenuSubItem({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement {
  return (
    <Box id={id} semantic="listitem" className={className} style={style}>
      {children}
    </Box>
  );
}

export function SidebarMenuSubButton({
  id,
  value,
  isActive,
  disabled,
  className,
  style,
  onClick,
  children,
}: Omit<SidebarMenuButtonProps, 'size' | 'tooltip'>): React.ReactElement {
  return (
    <SidebarMenuButton
      id={id}
      value={value}
      isActive={isActive}
      size="sm"
      disabled={disabled}
      className={className}
      style={style}
      onClick={onClick}
    >
      {children}
    </SidebarMenuButton>
  );
}

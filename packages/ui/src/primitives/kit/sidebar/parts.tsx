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
import { DEFAULT_SCROLL_SHADOW_SIZE_PX } from '../../../renderers/scroll-shadow.js';
import { composeStyles } from '../../../styles/sheet.js';
import {
  Box,
  Divider,
  Pressable,
  Row,
  ScrollView,
  Stack,
  Text,
  VectorGraphic,
} from '../../elements.js';
import { useControllable } from '../controllable.js';
import { SidebarWithinContext } from './context.js';

export interface SidebarPartProps {
  readonly id?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly children?: React.ReactNode;
}

export interface SidebarDisclosureState {
  readonly collapsible: boolean;
  readonly open: boolean;
  readonly toggle: (to?: boolean) => void;
}

const GroupDisclosureContext = React.createContext<SidebarDisclosureState | null>(null);
const CHEVRON_RIGHT = [{ d: 'm3.5 1.5 3.5 3.5-3.5 3.5' }] as const;

export interface SidebarSectionProps extends SidebarPartProps {
  readonly collapsible?: boolean;
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

export function SidebarInset({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement {
  return (
    <Box
      id={id}
      semantic="main"
      className={className}
      style={composeStyles({ layout: { flexGrow: 1, minWidth: px(0) } }, style)}
    >
      {children}
    </Box>
  );
}

export function SidebarHeader({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement {
  return (
    <Box
      id={id}
      className={className}
      style={composeStyles({ layout: { padding: insets(12, 12, 8, 12), flexShrink: 0 } }, style)}
    >
      {children}
    </Box>
  );
}

export function SidebarFooter({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement {
  return (
    <Box
      id={id}
      className={className}
      style={composeStyles({ layout: { padding: insets(8, 12, 12, 12), flexShrink: 0 } }, style)}
    >
      {children}
    </Box>
  );
}

export function SidebarContent({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement {
  return (
    <ScrollView
      id={id}
      orientation="vertical"
      shadowSizePx={DEFAULT_SCROLL_SHADOW_SIZE_PX}
      className={className}
      style={composeStyles(
        {
          layout: {
            display: 'flex',
            direction: 'column',
            gap: px(12),
            flexGrow: 1,
            flexShrink: 1,
            minHeight: px(0),
            padding: insets(4, 10),
          },
        },
        style,
      )}
    >
      {children}
    </ScrollView>
  );
}

export function SidebarSeparator({
  id,
  className,
  style,
}: Omit<SidebarPartProps, 'children'>): React.ReactElement {
  return (
    <Divider
      id={id}
      className={className}
      style={composeStyles(
        {
          layout: { margin: insets(4, 10) },
          material: new SolidMaterial(colorToken('separator')),
        },
        style,
      )}
    />
  );
}

export function SidebarSection({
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
    <GroupDisclosureContext.Provider value={state}>
      <Stack id={id} gapPx={4} className={className} style={style}>
        {children}
      </Stack>
    </GroupDisclosureContext.Provider>
  );
}

export const HausSidebarGroup = SidebarSection;

export function SidebarGroupLabel({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement | null {
  const { iconsOnly } = React.useContext(SidebarWithinContext);
  const group = React.useContext(GroupDisclosureContext);
  if (iconsOnly) return null;

  if (!group?.collapsible) {
    return (
      <Row
        id={id}
        className={className}
        style={composeStyles({ layout: { padding: insets(2, 10) } }, style)}
      >
        <Text size={11.5} weight={600} tone="muted">
          {children}
        </Text>
      </Row>
    );
  }

  return (
    <Pressable
      id={id}
      ariaExpanded={group.open}
      className={className}
      onActivate={() => group.toggle()}
      style={composeStyles(
        {
          layout: {
            display: 'flex',
            direction: 'row',
            alignItems: 'center',
            justifyContent: 'between',
            width: pct(100),
            padding: insets(4, 10),
          },
          material: new SolidMaterial(transparentColor),
          border: { width: 0, style: 'none', color: transparentColor },
          cursor: 'pointer',
        },
        style,
      )}
    >
      <Text size={11.5} weight={600} tone="muted">
        {children}
      </Text>
      <Box
        ariaHidden
        style={{
          transform: group.open ? { rotateDeg: 90 } : undefined,
          typography: { color: colorToken('textMuted') },
        }}
      >
        <VectorGraphic
          viewWidth={10}
          viewHeight={10}
          width={10}
          height={10}
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          paths={CHEVRON_RIGHT}
          ariaHidden
        />
      </Box>
    </Pressable>
  );
}

export function SidebarGroupAction({
  id,
  'aria-label': ariaLabel,
  className,
  style,
  onClick,
  children,
}: SidebarPartProps & {
  readonly 'aria-label'?: string;
  readonly onClick?: () => void;
}): React.ReactElement {
  return (
    <Pressable
      id={id}
      ariaLabel={ariaLabel}
      className={className}
      onActivate={onClick}
      style={composeStyles(
        {
          layout: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: px(24),
            height: px(24),
            padding: insets(0),
          },
          material: new SolidMaterial(transparentColor),
          corners: corners(8, 'superellipse', 1.4),
          border: { width: 0, style: 'none', color: transparentColor },
          typography: { color: colorToken('textMuted') },
          cursor: 'pointer',
          states: { hover: { material: new SolidMaterial(colorToken('glassWithin')) } },
        },
        style,
      )}
    >
      {children}
    </Pressable>
  );
}

export function SidebarGroupContent({
  id,
  className,
  style,
  children,
}: SidebarPartProps): React.ReactElement | null {
  const group = React.useContext(GroupDisclosureContext);
  const { iconsOnly } = React.useContext(SidebarWithinContext);
  if (group && !group.open && !iconsOnly) return null;
  return (
    <Box id={id} className={className} style={style}>
      {children}
    </Box>
  );
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, insets, px } from '../../ir/geometry.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { composeStyles } from '../../styles/sheet.js';
import {
  CONTROL_SIZES,
  createPersistentBarBackdropMaterial,
  type ControlSize,
} from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, HausLink, Row, Stack, Text } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { Button } from './button.js';
import { ButtonGroupContext, useControlSize } from './controllable.js';

export interface ToolbarItem {
  readonly id?: string;
  readonly label: string;
  readonly icon?: React.ReactNode;
  readonly href?: string;
  readonly target?: string;
  readonly disabled?: boolean;
  readonly pressed?: boolean;
  readonly onSelect?: () => void;
}

export type ToolbarEntry = readonly ToolbarItem[] | React.ReactNode | 'spacer';

export interface ToolbarProps {
  readonly id?: string;
  readonly items?: readonly ToolbarEntry[];
  readonly children?: React.ReactNode;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly size?: ControlSize;
  readonly groupStyle?: UiStyleSpec;
}

export interface ToolbarTitleProps {
  readonly id?: string;
  readonly title?: React.ReactNode;
  readonly subtitle?: React.ReactNode;
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly style?: UiStyleSpec;
}

export function ToolbarTitle({
  id,
  title,
  subtitle,
  children,
  className,
  style,
}: ToolbarTitleProps): React.ReactElement {
  return (
    <Stack
      id={id}
      gapPx={1}
      className={className}
      style={composeStyles({ layout: { minWidth: px(0) } }, style)}
    >
      <Text
        size={14}
        weight={600}
        style={{ typography: { size: 14, weight: 600, truncate: true, lineHeight: 1.2 } }}
      >
        {title ?? children}
      </Text>
      {subtitle != null && subtitle !== false && (
        <Text
          size={11.5}
          tone="muted"
          style={{ typography: { size: 11.5, truncate: true, lineHeight: 1.2 } }}
        >
          {subtitle}
        </Text>
      )}
    </Stack>
  );
}

export const HausToolbarTitle = ToolbarTitle;

function isToolbarGroup(entry: ToolbarEntry): entry is readonly ToolbarItem[] {
  return (
    Array.isArray(entry) &&
    entry.every(
      (item) =>
        item != null && typeof item === 'object' && !React.isValidElement(item) && 'label' in item,
    )
  );
}

function ToolbarButtonGroup({
  items,
  size,
  style,
}: {
  readonly items: readonly ToolbarItem[];
  readonly size: ControlSize;
  readonly style?: UiStyleSpec;
}): React.ReactElement {
  const dim = CONTROL_SIZES[size];
  return (
    <ToolbarGroup size={size} style={style}>
      {items.map((item, idx) =>
        item.href != null && !item.disabled ? (
          <HausLink
            key={`${item.label}-${idx}`}
            href={item.href}
            target={item.target}
            rel={item.target === '_blank' ? 'noopener' : undefined}
            title={item.icon != null ? item.label : undefined}
            id={item.id}
            style={{
              layout: {
                height: px(dim.height),
                padding: insets(0, dim.padX),
                flexShrink: 0,
                alignItems: 'center',
                justifyContent: 'center',
              },
              typography: { size: dim.fontSize, color: colorToken('textPrimary') },
            }}
            onPress={item.onSelect}
          >
            {item.icon ?? (
              <Text size={13} weight={500}>
                {item.label}
              </Text>
            )}
          </HausLink>
        ) : (
          <Button
            key={`${item.label}-${idx}`}
            id={item.id}
            variant="plain"
            size={size}
            icon={item.icon}
            aria-label={item.icon != null ? item.label : undefined}
            title={item.icon != null ? item.label : undefined}
            aria-pressed={item.pressed}
            disabled={item.disabled}
            onPress={item.onSelect}
          >
            {item.icon == null ? item.label : undefined}
          </Button>
        ),
      )}
    </ToolbarGroup>
  );
}

export function Toolbar({
  id,
  items,
  children,
  'aria-label': ariaLabel,
  className,
  style,
  size: explicitSize,
  groupStyle,
}: ToolbarProps): React.ReactElement {
  const size = useControlSize(explicitSize, 'md');
  return (
    <Row
      id={id}
      role="toolbar"
      ariaLabel={ariaLabel}
      gapPx={10}
      align="center"
      className={className}
      style={composeStyles(
        {
          layout: { minHeight: px(CONTROL_SIZES[size].height), padding: insets(0), flexShrink: 0 },
        },
        style,
      )}
    >
      {items
        ? items.map((entry, idx) =>
            entry === 'spacer' ? (
              <Box key={`spacer-${idx}`} style={{ layout: { flexGrow: 1, minWidth: px(8) } }} />
            ) : isToolbarGroup(entry) ? (
              <ToolbarButtonGroup
                key={`group-${idx}`}
                items={entry}
                size={size}
                style={groupStyle}
              />
            ) : (
              <Box
                key={`slot-${idx}`}
                style={{
                  layout: { display: 'inline-flex', alignItems: 'center', minWidth: px(0) },
                }}
              >
                {entry}
              </Box>
            ),
          )
        : children}
    </Row>
  );
}

export const HausToolbar = Toolbar;

export function ToolbarGroup({
  children,
  className,
  style,
  size: explicitSize,
}: {
  readonly children: React.ReactNode;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly size?: ControlSize;
}): React.ReactElement {
  const ctx = useHausUi();
  const size = useControlSize(explicitSize, 'md');
  const height = CONTROL_SIZES[size].height;
  return (
    <Row
      role="group"
      align="center"
      gapPx={2}
      className={className}
      style={composeStyles(
        {
          layout: {
            position: 'relative',
            height: px(height),
            minHeight: px(height),
            flexShrink: 0,
            padding: insets(0),
          },
          corners: corners(999, 'round'),
          border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
          material: createPersistentBarBackdropMaterial(ctx.theme, ctx.liquidGlass),
        },
        style,
      )}
    >
      <ButtonGroupContext.Provider value={true}>{children}</ButtonGroupContext.Provider>
      {!ctx.viewport.reducedTransparency && (
        <GlassRim preset="pill" radiusPx={height / 2} opacity={0.55} />
      )}
    </Row>
  );
}

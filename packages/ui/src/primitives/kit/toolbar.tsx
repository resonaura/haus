/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, insets, px, transparentColor } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { composeStyles } from '../../styles/sheet.js';
import { createGlassSurfaceMaterial } from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, HausLink, Pressable, Row, Stack, Text } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { GlassWithinContext } from './controllable.js';
import { useInteractivePress } from './press.js';

export interface ToolbarItem {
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
}: {
  readonly items: readonly ToolbarItem[];
}): React.ReactElement {
  const ctx = useHausUi();
  const within = React.useContext(GlassWithinContext);
  const press = useInteractivePress({
    active: true,
    reducedMotion: ctx.viewport.reducedMotion,
  });

  const itemStyle = (pressed?: boolean, disabled?: boolean): UiStyleSpec => ({
    layout: {
      display: 'inline-flex',
      direction: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: px(6),
      height: px(32),
      minWidth: px(36),
      padding: insets(0, 12),
    },
    material: new SolidMaterial(pressed ? colorToken('selectionHighlight') : transparentColor),
    corners: corners(999, 'round'),
    border: { width: 0, style: 'none', color: transparentColor },
    typography: { size: 13, weight: 500, color: colorToken('textPrimary') },
    opacity: disabled ? 0.38 : 1,
    cursor: disabled ? 'default' : 'pointer',
    states: disabled
      ? undefined
      : { hover: { material: new SolidMaterial(colorToken('glassWithin')) } },
  });

  return (
    <Box
      role="group"
      motionLayer={press.motionLayer}
      motionLayerRef={press.motionLayerRef}
      onLayout={press.onLayout}
      onPointerDownEvent={press.onPointerDownEvent}
      onPointerMoveEvent={press.onPointerMoveEvent}
      onPointerUpEvent={press.onPointerUpEvent}
      onPointerCancel={press.onPointerCancel}
      style={{
        layout: {
          position: 'relative',
          zIndex: 0,
          display: 'inline-flex',
          direction: 'row',
          alignItems: 'center',
          height: px(36),
          padding: insets(2),
          gap: px(2),
          overflow: 'hidden',
        },
        corners: corners(999, 'round'),
        border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
        selectNone: true,
      }}
    >
      <Box
        ariaHidden
        style={{
          layout: { position: 'absolute', inset: insets(0), zIndex: -1, overflow: 'hidden' },
          corners: corners(999, 'round'),
          material: createGlassSurfaceMaterial(ctx.theme, {
            variant: within ? 'within' : 'field',
            rimPreset: 'none',
            reducedTransparency: ctx.viewport.reducedTransparency,
          }),
          pointerEvents: 'none',
        }}
      />
      {items.map((item, idx) =>
        item.href != null && !item.disabled ? (
          <HausLink
            key={`${item.label}-${idx}`}
            href={item.href}
            target={item.target}
            rel={item.target === '_blank' ? 'noopener' : undefined}
            title={item.icon != null ? item.label : undefined}
            style={itemStyle(item.pressed, false)}
            onPress={item.onSelect}
          >
            {item.icon ?? (
              <Text size={13} weight={500}>
                {item.label}
              </Text>
            )}
          </HausLink>
        ) : (
          <Pressable
            key={`${item.label}-${idx}`}
            ariaLabel={item.icon != null ? item.label : undefined}
            title={item.icon != null ? item.label : undefined}
            ariaPressed={item.pressed}
            disabled={item.disabled}
            style={itemStyle(item.pressed, item.disabled)}
            onActivate={item.onSelect}
          >
            {item.icon ?? (
              <Text size={13} weight={500}>
                {item.label}
              </Text>
            )}
          </Pressable>
        ),
      )}
      {!ctx.viewport.reducedTransparency && <GlassRim preset="pill" radiusPx={18} opacity={0.55} />}
    </Box>
  );
}

export function Toolbar({
  id,
  items,
  children,
  'aria-label': ariaLabel,
  className,
  style,
}: ToolbarProps): React.ReactElement {
  return (
    <Row
      id={id}
      role="toolbar"
      ariaLabel={ariaLabel}
      gapPx={10}
      align="center"
      className={className}
      style={composeStyles({ layout: { minHeight: px(44), padding: insets(4, 0) } }, style)}
    >
      {items
        ? items.map((entry, idx) =>
            entry === 'spacer' ? (
              <Box key={`spacer-${idx}`} style={{ layout: { flexGrow: 1, minWidth: px(8) } }} />
            ) : isToolbarGroup(entry) ? (
              <ToolbarButtonGroup key={`group-${idx}`} items={entry} />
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

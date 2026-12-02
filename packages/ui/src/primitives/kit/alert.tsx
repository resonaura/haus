/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { composeStyles } from '../../styles/sheet.js';
import { createGlassSurfaceMaterial } from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Heading, Row, Text } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { GlassWithinContext, useControllable } from './controllable.js';
import { createSpring } from './spring.js';

export function useModalSpringPresence(open: boolean, reducedMotion: boolean) {
  const [shown, setShown] = React.useState(open);
  const [progress, setProgress] = React.useState(open ? 1 : 0);
  if (open && !shown) setShown(true);

  const reducedRef = React.useRef(reducedMotion);
  reducedRef.current = reducedMotion;

  React.useEffect(() => {
    if (!shown) return undefined;
    const leaving = !open;
    const spring = createSpring(
      leaving ? 1 : 0,
      leaving ? 900 : 520,
      leaving ? 60 : 42,
      (val) => {
        const clamped = Math.max(0, Math.min(1, val));
        setProgress(Number(clamped.toFixed(3)));
        if (leaving && val < 0.02) {
          setShown(false);
        }
      },
      () => reducedRef.current,
    );
    spring.set(leaving ? 0 : 1);
    return () => spring.stop();
  }, [open, shown]);

  return { shown, progress };
}

export interface AlertDialogProps {
  readonly id?: string;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly title?: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly actions?: React.ReactNode;
  readonly dismissible?: boolean;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: React.ReactNode;
}

/**
 * Centered Liquid Glass alert card that swells into place (`520/42` spring)
 * and shrinks away cleanly on close (`900/60` spring).
 */
export function AlertDialog({
  id,
  open: controlled,
  defaultOpen = false,
  title,
  description,
  actions,
  dismissible = true,
  className,
  style,
  onOpenChange,
  children,
}: AlertDialogProps): React.ReactElement | null {
  const ctx = useHausUi();
  const autoId = React.useId();
  const baseId = id ?? autoId;
  const [open, setOpen] = useControllable(controlled, defaultOpen, onOpenChange);
  const { shown, progress } = useModalSpringPresence(open, ctx.viewport.reducedMotion);

  React.useEffect(() => {
    if (!shown || !open || !dismissible) return undefined;
    return ctx.host.subscribeEscape?.(() => setOpen(false));
  }, [ctx.host, dismissible, open, setOpen, shown]);

  if (!shown) return null;

  const dialog = (
    <Box
      style={{
        layout: {
          position: 'fixed',
          inset: insets(0),
          zIndex: 80,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: insets(20),
        },
        material: new SolidMaterial(colorToken('backdrop', Number((0.45 * progress).toFixed(3)))),
      }}
      onBackdropPress={() => {
        if (dismissible && open) setOpen(false);
      }}
      stopPropagation
    >
      <GlassWithinContext.Provider value={true}>
        <Box
          id={baseId}
          role={dismissible ? 'dialog' : 'alertdialog'}
          ariaModal
          ariaLabelledBy={title != null ? `${baseId}-title` : undefined}
          ariaDescribedBy={description != null ? `${baseId}-desc` : undefined}
          className={className}
          stopPropagation
          style={composeStyles(
            {
              layout: {
                position: 'relative',
                display: 'flex',
                direction: 'column',
                gap: px(12),
                width: pct(100),
                maxWidth: px(320),
                padding: insets(20),
                overflow: 'hidden',
              },
              material: createGlassSurfaceMaterial(ctx.theme, {
                variant: 'regular',
                rimPreset: 'none',
                reducedTransparency: ctx.viewport.reducedTransparency,
              }),
              corners: corners(26, 'superellipse', 1.4),
              border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
              shadows: [{ offsetX: 0, offsetY: 18, blurRadius: 48, color: colorToken('shadow') }],
              opacity: Math.min(1, progress / 0.6),
              transform: { scale: Number((0.92 + 0.08 * progress).toFixed(3)) },
            },
            style,
          )}
        >
          {title != null && (
            <Heading id={`${baseId}-title`} level={2} size={17} weight={600}>
              {title}
            </Heading>
          )}
          {description != null && (
            <Text id={`${baseId}-desc`} asParagraph size={13.5} tone="secondary">
              {description}
            </Text>
          )}
          {children}
          {actions != null && (
            <Row gapPx={8} justify="end" style={{ layout: { margin: insets(4, 0, 0, 0) } }}>
              {actions}
            </Row>
          )}
          {!ctx.viewport.reducedTransparency && (
            <GlassRim preset="panel" radiusPx={26} opacity={0.72} />
          )}
        </Box>
      </GlassWithinContext.Provider>
    </Box>
  );

  return <>{ctx.portal ? ctx.portal(dialog) : dialog}</>;
}

export const HausAlertDialog = AlertDialog;

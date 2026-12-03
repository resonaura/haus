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
import { DEFAULT_SCROLL_SHADOW_SIZE_PX } from '../../renderers/scroll-shadow.js';
import { composeStyles } from '../../styles/sheet.js';
import { createGlassSurfaceMaterial, type ControlSize } from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Heading, Row, ScrollView, Stack, VectorGraphic } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { useModalSpringPresence } from './alert.js';
import { Button, type ButtonProps } from './button.js';
import { GlassWithinContext, ModalControlSizeContext, useControllable } from './controllable.js';

interface ModalWithinValue {
  readonly titleId: string;
  readonly close: () => void;
}

const ModalWithinContext = React.createContext<ModalWithinValue | null>(null);

function useModalContext(partName: string): ModalWithinValue {
  const val = React.useContext(ModalWithinContext);
  if (!val) throw new Error(`${partName} must be used within a Modal`);
  return val;
}

export function ModalHeader({
  className,
  style,
  children,
}: {
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return (
    <Row
      className={className}
      justify="between"
      align="center"
      gapPx={12}
      style={composeStyles({ layout: { padding: insets(16, 20, 12, 20), flexShrink: 0 } }, style)}
    >
      {children}
    </Row>
  );
}

export function ModalTitle({
  className,
  style,
  children,
}: {
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const modal = useModalContext('ModalTitle');
  return (
    <Heading
      id={modal.titleId}
      level={2}
      size={17}
      weight={600}
      className={className}
      style={style}
    >
      {children}
    </Heading>
  );
}

export function ModalAction({
  className,
  style,
  children,
}: {
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return (
    <Box className={className} style={composeStyles({ layout: { flexShrink: 0 } }, style)}>
      {children}
    </Box>
  );
}

const MODAL_CLOSE_PATHS = [{ d: 'M3.5 3.5l9 9M12.5 3.5l-9 9' }] as const;

export function ModalClose({ children, icon, onClick, ...rest }: ButtonProps): React.ReactElement {
  const modal = useModalContext('ModalClose');
  const crossOnly = children == null && icon == null;
  const crossGlyph = (
    <VectorGraphic
      viewWidth={16}
      viewHeight={16}
      width={15}
      height={15}
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      paths={MODAL_CLOSE_PATHS}
      ariaHidden
    />
  );

  return (
    <Button
      aria-label={crossOnly ? 'Close' : rest['aria-label']}
      icon={crossOnly ? crossGlyph : icon}
      size={crossOnly ? 'md' : rest.size}
      onClick={() => {
        onClick?.();
        modal.close();
      }}
      {...rest}
    >
      {children}
    </Button>
  );
}

export function ModalBody({
  className,
  style,
  children,
}: {
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return (
    <ScrollView
      orientation="vertical"
      shadowSizePx={DEFAULT_SCROLL_SHADOW_SIZE_PX}
      className={className}
      style={composeStyles(
        {
          layout: {
            display: 'flex',
            direction: 'column',
            flexGrow: 1,
            flexShrink: 1,
            minHeight: px(0),
            padding: insets(4, 20, 18, 20),
          },
        },
        style,
      )}
    >
      {children}
    </ScrollView>
  );
}

export function ModalFooter({
  className,
  style,
  children,
}: {
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return (
    <Row
      className={className}
      justify="end"
      align="center"
      gapPx={8}
      style={composeStyles(
        {
          layout: { padding: insets(12, 20, 18, 20), flexShrink: 0 },
          border: { width: 0.5, style: 'solid', color: colorToken('separator') },
        },
        style,
      )}
    >
      {children}
    </Row>
  );
}

export interface ModalProps {
  readonly id?: string;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly title?: React.ReactNode;
  readonly closeButton?: boolean;
  readonly action?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly dismissible?: boolean;
  readonly size?: ControlSize;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: React.ReactNode;
}

const isPart = (
  node: React.ReactNode,
  partType: unknown,
): node is React.ReactElement<{ children?: React.ReactNode }> =>
  React.isValidElement(node) && node.type === partType;

function ModalRoot({
  id,
  open: controlled,
  defaultOpen = false,
  title,
  closeButton = true,
  action,
  footer,
  dismissible = true,
  size,
  'aria-label': ariaLabel,
  className,
  style,
  onOpenChange,
  children,
}: ModalProps): React.ReactElement | null {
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

  const list = React.Children.toArray(children);
  const customHeader = list.find((n) => isPart(n, ModalHeader));
  const customFooter = list.find((n) => isPart(n, ModalFooter));
  const customBody = list.find((n) => isPart(n, ModalBody));

  const header =
    customHeader ??
    (title != null || closeButton || action != null ? (
      <ModalHeader>
        {action != null && closeButton ? <ModalClose /> : null}
        {title != null ? <ModalTitle>{title}</ModalTitle> : <Box />}
        {action != null ? <ModalAction>{action}</ModalAction> : closeButton ? <ModalClose /> : null}
      </ModalHeader>
    ) : null);

  const body = customBody ?? (
    <ModalBody>
      <Stack gapPx={12}>
        {list.filter((n) => !isPart(n, ModalHeader) && !isPart(n, ModalFooter))}
      </Stack>
    </ModalBody>
  );

  const foot = customFooter ?? (footer != null ? <ModalFooter>{footer}</ModalFooter> : null);
  const within: ModalWithinValue = {
    titleId: `${baseId}-title`,
    close: () => {
      if (open) setOpen(false);
    },
  };

  const modalNode = (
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
        material: new SolidMaterial(colorToken('backdrop', Number((0.48 * progress).toFixed(3)))),
      }}
      onBackdropPress={() => {
        if (dismissible && open) setOpen(false);
      }}
      stopPropagation
    >
      <GlassWithinContext.Provider value={true}>
        <ModalControlSizeContext.Provider value={size}>
          <ModalWithinContext.Provider value={within}>
            <Box
              id={baseId}
              role="dialog"
              ariaModal
              ariaLabel={ariaLabel}
              ariaLabelledBy={ariaLabel == null && title != null ? within.titleId : undefined}
              className={className}
              stopPropagation
              style={composeStyles(
                {
                  layout: {
                    position: 'relative',
                    zIndex: 0,
                    display: 'flex',
                    direction: 'column',
                    width: pct(100),
                    maxWidth: px(520),
                    maxHeight: pct(88),
                    overflow: 'hidden',
                  },
                  corners: corners(30, 'superellipse', 1.4),
                  border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
                  shadows: [
                    { offsetX: 0, offsetY: 22, blurRadius: 56, color: colorToken('shadow') },
                  ],
                  opacity: Math.min(1, progress / 0.6),
                  transform: { scale: Number((0.92 + 0.08 * progress).toFixed(3)) },
                },
                style,
              )}
            >
              <Box
                ariaHidden
                style={{
                  layout: {
                    position: 'absolute',
                    inset: insets(0),
                    zIndex: -1,
                    overflow: 'hidden',
                  },
                  corners: style?.corners ?? corners(30, 'superellipse', 1.4),
                  material: createGlassSurfaceMaterial(ctx.theme, {
                    variant: 'regular',
                    rimPreset: 'none',
                    reducedTransparency: ctx.viewport.reducedTransparency,
                  }),
                  pointerEvents: 'none',
                }}
              />
              {header}
              {body}
              {foot}
              {!ctx.viewport.reducedTransparency && (
                <GlassRim preset="panel" radiusPx={30} opacity={0.74} />
              )}
            </Box>
          </ModalWithinContext.Provider>
        </ModalControlSizeContext.Provider>
      </GlassWithinContext.Provider>
    </Box>
  );

  return <>{ctx.portal ? ctx.portal(modalNode) : modalNode}</>;
}

export const Modal = Object.assign(ModalRoot, {
  Header: ModalHeader,
  Title: ModalTitle,
  Action: ModalAction,
  Close: ModalClose,
  Body: ModalBody,
  Footer: ModalFooter,
});

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, insets, pct, px } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import type { UiStyleSpec } from '../../../ir/node.js';
import { composeStyles } from '../../../styles/sheet.js';
import { createGlassSurfaceMaterial } from '../../../tokens/controls.js';
import { useHausUi } from '../../context.js';
import { Box, VectorGraphic } from '../../elements.js';
import { GlassRim } from '../../glass-rim.js';
import { Button, type ButtonProps } from '../button.js';
import { GlassWithinContext, useControllable } from '../controllable.js';

export type SidebarCollapsible = 'offcanvas' | 'icon' | 'none';

export interface SidebarContextValue {
  readonly state: 'expanded' | 'collapsed';
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly openMobile: boolean;
  readonly setOpenMobile: (open: boolean) => void;
  readonly isMobile: boolean;
  readonly toggleSidebar: () => void;
}

export interface SidebarInternalContextValue extends SidebarContextValue {
  readonly id: string;
}

export const SidebarSharedContext = React.createContext<SidebarInternalContextValue | null>(null);

export function useSidebar(): SidebarContextValue {
  const ctx = React.useContext(SidebarSharedContext);
  if (!ctx) throw new Error('useSidebar must be used within a SidebarProvider.');
  return ctx;
}

export interface SidebarProviderProps {
  readonly id?: string;
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly shortcut?: string | false;
  readonly breakpoint?: number;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: React.ReactNode;
}

export function SidebarProvider({
  id: explicitId,
  defaultOpen = true,
  open: controlled,
  shortcut = 'b',
  breakpoint = 768,
  className,
  style,
  onOpenChange,
  children,
}: SidebarProviderProps): React.ReactElement {
  const ctx = useHausUi();
  const autoId = React.useId();
  const id = explicitId ?? autoId;
  const [open, setOpen] = useControllable(controlled, defaultOpen, onOpenChange);
  const [openMobile, setOpenMobile] = React.useState(false);
  const [measuredWidth, setMeasuredWidth] = React.useState(ctx.viewport.width);
  const isMobile = measuredWidth > 0 && measuredWidth < breakpoint;

  const toggleSidebar = React.useCallback(() => {
    if (isMobile) setOpenMobile((cur) => !cur);
    else setOpen(!open);
  }, [isMobile, open, setOpen]);

  React.useEffect(() => {
    if (!shortcut || typeof window === 'undefined') return undefined;
    const key = shortcut.toLowerCase();
    const handler = (ev: KeyboardEvent) => {
      if (ev.key.toLowerCase() !== key || !(ev.metaKey || ev.ctrlKey) || ev.altKey || ev.shiftKey) {
        return;
      }
      ev.preventDefault();
      toggleSidebar();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [shortcut, toggleSidebar]);

  const shared = React.useMemo<SidebarInternalContextValue>(
    () => ({
      id,
      state: open ? 'expanded' : 'collapsed',
      open,
      setOpen,
      openMobile,
      setOpenMobile,
      isMobile,
      toggleSidebar,
    }),
    [id, isMobile, open, openMobile, setOpen, toggleSidebar],
  );

  return (
    <SidebarSharedContext.Provider value={shared}>
      <Box
        className={className}
        onLayout={(sz) => {
          if (sz.width > 0 && Math.abs(sz.width - measuredWidth) > 1) setMeasuredWidth(sz.width);
        }}
        style={composeStyles(
          {
            layout: {
              position: 'relative',
              display: 'flex',
              direction: 'row',
              width: pct(100),
              minHeight: pct(100),
            },
          },
          style,
        )}
      >
        {children}
      </Box>
    </SidebarSharedContext.Provider>
  );
}

export interface SidebarWithinState {
  readonly collapsible: SidebarCollapsible;
  readonly iconsOnly: boolean;
  readonly value: string | null;
  readonly select: (value: string) => void;
}

export const SidebarWithinContext = React.createContext<SidebarWithinState>({
  collapsible: 'none',
  iconsOnly: false,
  value: null,
  select: () => undefined,
});

export interface SidebarProps {
  readonly id?: string;
  readonly side?: 'start' | 'end';
  readonly collapsible?: SidebarCollapsible;
  readonly value?: string | null;
  readonly defaultValue?: string | null;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onValueChange?: (value: string) => void;
  readonly children?: React.ReactNode;
}

export function Sidebar({
  id,
  side = 'start',
  collapsible: requested = 'offcanvas',
  value: controlled,
  defaultValue = null,
  'aria-label': ariaLabel = 'Sidebar',
  className,
  style,
  onValueChange,
  children,
}: SidebarProps): React.ReactElement | null {
  const ctx = useHausUi();
  const shared = React.useContext(SidebarSharedContext);
  const collapsible = shared ? requested : 'none';
  const isMobile = Boolean(shared?.isMobile && collapsible !== 'none');
  const open = isMobile
    ? Boolean(shared?.openMobile)
    : collapsible === 'none' || Boolean(shared?.open);
  const iconsOnly = !open && collapsible === 'icon' && !isMobile;

  const [value, setValue] = useControllable<string | null, string>(
    controlled,
    defaultValue,
    onValueChange,
  );

  const select = React.useCallback(
    (next: string) => {
      setValue(next);
      if (isMobile) shared?.setOpenMobile(false);
    },
    [isMobile, setValue, shared],
  );

  React.useEffect(() => {
    if (!isMobile || !open) return undefined;
    return ctx.host.subscribeEscape?.(() => shared?.setOpenMobile(false));
  }, [ctx.host, isMobile, open, shared]);

  const within = React.useMemo<SidebarWithinState>(
    () => ({ collapsible, iconsOnly, value, select }),
    [collapsible, iconsOnly, select, value],
  );

  if (!open && collapsible === 'offcanvas' && !isMobile) return null;
  if (isMobile && !open) return null;

  const panelWidth = iconsOnly ? 58 : 244;

  const panel = (
    <GlassWithinContext.Provider value={true}>
      <SidebarWithinContext.Provider value={within}>
        <Box
          id={id ?? shared?.id}
          semantic="nav"
          ariaLabel={ariaLabel}
          className={className}
          style={composeStyles(
            {
              layout: {
                position: isMobile ? 'fixed' : 'relative',
                ...(isMobile
                  ? {
                      inset:
                        side === 'end'
                          ? { top: px(8), right: px(8), bottom: px(8) }
                          : { top: px(8), left: px(8), bottom: px(8) },
                      zIndex: 75,
                    }
                  : {}),
                display: 'flex',
                direction: 'column',
                width: px(panelWidth),
                flexShrink: 0,
                overflow: 'hidden',
              },
              material: createGlassSurfaceMaterial(ctx.theme, {
                variant: 'sidebar',
                rimPreset: 'none',
                reducedTransparency: ctx.viewport.reducedTransparency,
              }),
              corners: corners(22, 'superellipse', 1.4),
              border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
              transitionMs: 180,
            },
            style,
          )}
        >
          {children}
          {!ctx.viewport.reducedTransparency && (
            <GlassRim preset="panel" radiusPx={22} opacity={0.58} />
          )}
        </Box>
      </SidebarWithinContext.Provider>
    </GlassWithinContext.Provider>
  );

  if (!isMobile) return panel;

  return (
    <Box
      onBackdropPress={() => shared?.setOpenMobile(false)}
      stopPropagation
      style={{
        layout: { position: 'fixed', inset: insets(0), zIndex: 74 },
        material: new SolidMaterial(colorToken('backdrop', 0.42)),
      }}
    >
      {panel}
    </Box>
  );
}

const SIDEBAR_RECTS = [
  { x: 2.25, y: 3.75, width: 13.5, height: 10.5, rx: 2.75, stroke: 'currentColor', fill: 'none' },
] as const;
const SIDEBAR_PATHS = [{ d: 'M6.75 3.75v10.5' }] as const;

export function SidebarTrigger({ icon, onClick, ...rest }: ButtonProps): React.ReactElement {
  const shared = useSidebar() as SidebarInternalContextValue;
  const shown = shared.isMobile ? shared.openMobile : shared.open;
  const defaultIcon = (
    <VectorGraphic
      viewWidth={18}
      viewHeight={18}
      width={18}
      height={18}
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinejoin="round"
      rects={SIDEBAR_RECTS}
      paths={SIDEBAR_PATHS}
      ariaHidden
    />
  );

  return (
    <Button
      icon={icon ?? defaultIcon}
      aria-label="Toggle Sidebar"
      aria-controls={shared.id}
      aria-expanded={shown}
      onClick={() => {
        onClick?.();
        shared.toggleSidebar();
      }}
      {...rest}
    />
  );
}

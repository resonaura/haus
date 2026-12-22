/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { colorToken, corners, insets, mixColor, px, transparentColor } from '@kgx/ir';
import { GradientMaterial, SolidMaterial } from '@kgx/ir';
import type { UiStyleSpec } from '@kgx/ir';
import { useAdaptive, useKgxUi } from '@kgx/ui';
import { Box, Pressable, Text } from '@kgx/ui';
import { GlassRim } from '@kgx/ui';
import { ProgressiveBlur } from '@kgx/ui';
import { resolveColorToCss } from '@kgx/host';
import {
  DESKTOP_WINDOW_CONTROLS_CLEARANCE,
  resolveWindowControlsPlacement,
  type DesktopWindowControlsMode,
} from '@kgx/ui';
import { createPersistentBarBackdropMaterial } from '@kgx/theme-mizu';
import { type HomeCategoryDockGlass } from './category/filter.js';
import { UiIcon } from './icon.js';

const row = {
  display: 'flex',
  direction: 'row',
  alignItems: 'center',
} as const;

const iconButton: UiStyleSpec = {
  layout: {
    ...row,
    gap: px(6),
    padding: insets(6),
    minWidth: px(31),
    minHeight: px(31),
    justifyContent: 'center',
    position: 'relative',
    flexShrink: 0,
  },
  corners: corners(9),
  transitionMs: 150,
  states: {
    hover: {
      material: new SolidMaterial(colorToken('surfaceHover')),
      textColor: colorToken('textPrimary'),
    },
  },
};

export function DesktopTopbar({
  homeName,
  heading,
  demo,
  userName,
  notificationCount = 0,
  hasAttention,
  onOpenNavigation,
  onBack,
  onSearch,
  onNotifications,
  onSettings,
  inset,
  showMenu,
  windowControls,
  fullscreen = false,
  liquidGlass,
  underBlurHeightPx = 0,
  hideUnderBlurPass = false,
}: {
  readonly homeName: string;
  readonly heading: string;
  readonly demo?: boolean;
  readonly userName?: string;
  readonly notificationCount?: number;
  readonly hasAttention?: boolean;
  readonly onOpenNavigation?: () => void;
  /** Leads to the page before this one; takes the place of the home mark. */
  readonly onBack?: () => void;
  readonly onSearch: () => void;
  readonly onNotifications: () => void;
  readonly onSettings: () => void;
  readonly inset?: number;
  readonly showMenu?: boolean;
  readonly windowControls?: DesktopWindowControlsMode;
  readonly fullscreen?: boolean;
  readonly liquidGlass?: HomeCategoryDockGlass;
  readonly underBlurHeightPx?: number;
  readonly hideUnderBlurPass?: boolean;
}) {
  const { theme, viewport } = useKgxUi();
  const compact = viewport.width <= 760;
  const padX = inset ?? (compact ? 19 : viewport.width <= 1180 ? 25 : 32);
  const hasRightControls = resolveWindowControlsPlacement(windowControls, fullscreen) === 'right';
  const padRight = hasRightControls
    ? Math.max(padX, DESKTOP_WINDOW_CONTROLS_CLEARANCE.rightWidthPx)
    : padX;
  const barHeight = compact ? 57 : 61;
  const safeTop = useAdaptive((environment) => environment.safeArea.top);
  const safeLeft = useAdaptive((environment) => environment.safeArea.left);
  const safeRight = useAdaptive((environment) => environment.safeArea.right);
  const menuVisible = Boolean(onOpenNavigation && (showMenu ?? compact));
  const mutedInk = resolveColorToCss(colorToken('textMuted'), theme, false);

  const useUnifiedProgressiveCurtain = underBlurHeightPx > 0 && !viewport.reducedTransparency;

  return (
    <Box
      semantic="header"
      className="topbar"
      dataAttrs={{ 'data-kgx-topbar': 'shared' }}
      style={{
        layout: {
          ...row,
          minHeight: px(barHeight + safeTop),
          flexShrink: 0,
          padding: { top: px(safeTop), left: px(padX + safeLeft), right: px(padRight + safeRight) },
          justifyContent: 'between',
          position: 'relative',
          zIndex: 20,
          overflow: 'visible',
        },
        material: useUnifiedProgressiveCurtain
          ? undefined
          : createPersistentBarBackdropMaterial(theme, liquidGlass),
      }}
    >
      {useUnifiedProgressiveCurtain && (
        <Box
          ariaHidden
          className="topbar-progressive-blur"
          dataAttrs={{ 'data-haus-topbar-blur': 'shared' }}
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(0), left: px(0), right: px(0) },
              height: px(barHeight + safeTop + underBlurHeightPx),
              zIndex: 0,
            },
            pointerEvents: 'none',
          }}
        >
          {!hideUnderBlurPass && (
            <ProgressiveBlur
              edge="top"
              maxRadius={18}
              start={0}
              style={{ layout: { position: 'absolute', inset: insets(0) } }}
            />
          )}
          <Box
            ariaHidden
            style={{
              layout: {
                position: 'absolute',
                inset: { top: px(0), left: px(0), right: px(0) },
                height: px(Math.max(0, barHeight + safeTop - 3)),
              },
              pointerEvents: 'none',
              material: new GradientMaterial(
                [
                  { offset: 0, color: colorToken('canvas', 0.98) },
                  { offset: 0.62, color: colorToken('canvas', 0.64) },
                  { offset: 1, color: transparentColor },
                ],
                180,
                'linear',
              ),
            }}
          />
        </Box>
      )}
      <Box
        className="breadcrumb"
        style={{
          layout: {
            ...row,
            gap: px(compact ? 7 : 11),
            minWidth: px(0),
            position: 'relative',
            zIndex: 1,
          },
        }}
      >
        {menuVisible && (
          <Pressable
            className="mobile-menu icon-button"
            id="topbar-navigation"
            ariaLabel="Open navigation"
            style={iconButton}
            onActivate={onOpenNavigation}
          >
            <UiIcon name="menu" size={20} color={mutedInk} />
          </Pressable>
        )}
        {onBack ? (
          <Pressable
            id="topbar-back"
            ariaLabel="Back"
            style={{
              ...iconButton,
              layout: {
                ...iconButton.layout,
                minWidth: px(44),
                minHeight: px(44),
                margin: { left: px(-12) },
              },
            }}
            onActivate={onBack}
          >
            <UiIcon name="chevron-left" size={22} color={mutedInk} />
          </Pressable>
        ) : (
          <UiIcon name="house" size={15} color={mutedInk} />
        )}
        {!compact && (
          <>
            <Text
              tone="muted"
              size={11}
              style={{ typography: { maxLines: 1, whiteSpace: 'nowrap' } }}
            >
              {homeName}
            </Text>
            <UiIcon name="chevron-right" size={13} color={mutedInk} />
          </>
        )}
        <Text
          semantic="strong"
          tone="primary"
          size={11}
          weight={600}
          style={{ typography: { maxLines: 1, whiteSpace: 'nowrap' } }}
        >
          {heading}
        </Text>
      </Box>
      <Box
        className="topbar-actions"
        style={{
          layout: {
            ...row,
            gap: px(compact ? 10 : 15),
            flexShrink: 0,
            position: 'relative',
            zIndex: 1,
          },
        }}
      >
        {demo && !compact && (
          <Text
            className="demo-badge"
            tone="muted"
            size={8}
            weight={600}
            style={{
              layout: { padding: insets(5, 9), flexShrink: 0 },
              border: { width: 1, color: colorToken('border') },
              corners: corners(999, 'round'),
              typography: { letterSpacing: 0.12, lineHeight: 1.1, whiteSpace: 'nowrap' },
            }}
          >
            DEMO HOME
          </Text>
        )}
        <Pressable
          className="icon-button"
          id="home-search"
          ariaLabel="Search devices"
          style={iconButton}
          onActivate={onSearch}
        >
          <UiIcon name="search" size={19} color={mutedInk} />
          {!compact && (
            <Box
              className="shortcut"
              style={{
                layout: { ...row, gap: px(2), padding: insets(3, 5) },
                corners: corners(4),
                material: new SolidMaterial(colorToken('soft')),
                pointerEvents: 'none',
              }}
            >
              <UiIcon name="command" size={9.5} color={mutedInk} />
              <Text tone="muted" size={9} style={{ typography: { lineHeight: 1 } }}>
                K
              </Text>
            </Box>
          )}
        </Pressable>
        <Pressable
          className="icon-button notification-button"
          id="home-attention"
          ariaLabel={`Notifications${notificationCount ? `, ${notificationCount}` : ''}`}
          style={iconButton}
          onActivate={onNotifications}
        >
          <UiIcon name="bell" size={19} color={mutedInk} />
          {(notificationCount > 0 || hasAttention) && (
            <Box
              ariaHidden
              style={{
                layout: {
                  width: px(6),
                  height: px(6),
                  position: 'absolute',
                  inset: { top: px(5), right: px(6) },
                },
                corners: corners(999, 'round'),
                border: { width: 1, color: colorToken('canvas') },
                material: new SolidMaterial(colorToken('warning')),
                pointerEvents: 'none',
              }}
            />
          )}
        </Pressable>
        <Box
          className="topbar-divider"
          ariaHidden
          style={{
            layout: { width: px(1), height: px(20), flexShrink: 0 },
            material: new SolidMaterial(colorToken('border')),
          }}
        />
        <Pressable
          className="profile-button"
          id="home-settings"
          ariaLabel="Home settings"
          dataAttrs={{ 'data-kgx-topbar-profile': 'shared' }}
          style={{
            layout: {
              ...row,
              width: px(29),
              height: px(29),
              justifyContent: 'center',
              position: 'relative',
              overflow: 'hidden',
              flexShrink: 0,
            },
            corners: corners(999, 'round'),
            border: { width: 1, color: colorToken('materialEdge') },
            material: viewport.reducedTransparency
              ? new SolidMaterial(colorToken('card'))
              : new GradientMaterial(
                  [
                    { offset: 0, color: colorToken('materialTop') },
                    { offset: 1, color: colorToken('materialBottom') },
                  ],
                  155,
                  'linear',
                ),
            shadows: [
              { offsetX: 0, offsetY: 2, blurRadius: 6, color: colorToken('materialShadow') },
            ],
            transitionMs: 150,
            states: {
              hover: {
                border: { width: 1, color: colorToken('border') },
                transform: { scale: 1.04 },
              },
              pressed: { transform: { scale: 0.96 } },
            },
          }}
          onActivate={onSettings}
        >
          <Text tone="primary" size={12.5} weight={600} style={{ typography: { lineHeight: 1 } }}>
            {userName?.slice(0, 1) ?? 'H'}
          </Text>
          <GlassRim preset="circle" radiusPx={13.5} opacity={0.74} />
        </Pressable>
      </Box>
      {underBlurHeightPx <= 0 && (
        <Box
          ariaHidden
          style={{
            layout: {
              position: 'absolute',
              inset: { right: px(0), bottom: px(0), left: px(0) },
              height: px(1),
            },
            material: new SolidMaterial(mixColor(transparentColor, colorToken('border'), 0.7)),
            pointerEvents: 'none',
          }}
        />
      )}
    </Box>
  );
}

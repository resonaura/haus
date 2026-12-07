/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  colorToken,
  corners,
  insets,
  mixColor,
  pct,
  px,
  rgba,
  transparentColor,
} from '../../ir/geometry.js';
import { GradientMaterial, SolidMaterial } from '../../ir/materials.js';
import { useHausUi } from '../../primitives/context.js';
import { Box, Row, ScrollView, Stack, Text } from '../../primitives/elements.js';
import { GlassRim } from '../../primitives/glass-rim.js';
import { SCROLL_SHADOW_PRESETS } from '../../renderers/scroll-shadow.js';
import { DESKTOP_SIDEBAR_CHROME, DESKTOP_TRAFFIC_LIGHT_POSITION } from '../../tokens/chrome.js';
import { UiIcon } from '../icon.js';
import type { OnboardingShellProps } from './types.js';

/** Traffic-light clearance width on macOS: `x=22` + ~68px controls + 18px breathing gap. */
const MAC_TRAFFIC_LIGHT_CLEARANCE_PX = DESKTOP_TRAFFIC_LIGHT_POSITION.x + 86;

/**
 * Full-window onboarding & home-connection layout frame.
 * Reserves safe clearance for macOS traffic lights, centers the elevated glass stage card
 * away from all screen edges, and scrolls cleanly on compact windows without clipping.
 */
export function OnboardingShell({
  maxWidthPx = 540,
  trafficLights = false,
  fullscreen = false,
  topLeading,
  topTrailing,
  footerNote,
  children,
}: OnboardingShellProps) {
  const { theme, viewport } = useHausUi();
  const dark = theme.mode === 'dark';
  const compact = viewport.width <= 680;
  const reserveTrafficLights = trafficLights && !fullscreen;
  const topBarHeightPx = reserveTrafficLights ? DESKTOP_SIDEBAR_CHROME.controlsInsetPx : 52;
  const topBarLeftPx = reserveTrafficLights ? MAC_TRAFFIC_LIGHT_CLEARANCE_PX : compact ? 20 : 28;
  const topBarRightPx = compact ? 20 : 28;
  const stagePadX = compact ? 20 : 36;
  const cardPadY = compact ? 22 : 28;
  const cardPadX = compact ? 20 : 30;

  return (
    <Box
      id="onboarding-shell"
      style={{
        layout: {
          position: 'relative',
          display: 'flex',
          direction: 'column',
          width: pct(100),
          height: pct(100),
          overflow: 'hidden',
        },
        material: new SolidMaterial(colorToken('canvas')),
      }}
    >
      {!viewport.reducedTransparency && (
        <Box
          ariaHidden
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(0), left: px(0), right: px(0), bottom: px(0) },
            },
            material: new GradientMaterial(
              [
                {
                  offset: 0,
                  color: dark ? rgba(255, 255, 255, 0.045) : rgba(0, 0, 0, 0.025),
                },
                { offset: 0.55, color: transparentColor },
                { offset: 1, color: transparentColor },
              ],
              0,
              'radial',
              undefined,
              { centerX: 0.5, centerY: 0.22, radiusX: 0.72, radiusY: 0.6, shape: 'ellipse' },
            ),
            pointerEvents: 'none',
          }}
        />
      )}

      <Row
        id="onboarding-topbar"
        align="center"
        justify="between"
        gapPx={12}
        style={{
          layout: {
            width: pct(100),
            minHeight: px(topBarHeightPx),
            flexShrink: 0,
            padding: insets(
              reserveTrafficLights ? 10 : 8,
              topBarRightPx,
              8,
              topBarLeftPx,
            ),
            position: 'relative',
            zIndex: 10,
          },
        }}
      >
        <Row align="center" gapPx={10} style={{ layout: { minWidth: px(0) } }}>
          {topLeading ?? (
            <Row
              id="onboarding-brand-pill"
              align="center"
              gapPx={7}
              style={{
                layout: {
                  padding: insets(5, 10),
                  flexShrink: 0,
                },
                material: new SolidMaterial(
                  mixColor(transparentColor, colorToken('ink'), dark ? 0.055 : 0.04),
                ),
                border: { width: 1, color: colorToken('borderSubtle') },
                corners: corners(999, 'round'),
              }}
            >
              <UiIcon name="house" size={14} strokeWidth={1.9} />
              <Text
                size={11.5}
                weight={600}
                tone="secondary"
                style={{ typography: { letterSpacing: 0.04, lineHeight: 1.1 } }}
              >
                Haus
              </Text>
            </Row>
          )}
        </Row>
        <Row align="center" gapPx={8} style={{ layout: { flexShrink: 0 } }}>
          {topTrailing}
        </Row>
      </Row>

      <ScrollView
        id="onboarding-scroll"
        scrollId="onboarding-scroll"
        orientation="vertical"
        shadowSizePx={SCROLL_SHADOW_PRESETS.main}
        style={{
          layout: {
            flexGrow: 1,
            minHeight: px(0),
            width: pct(100),
            direction: 'column',
            position: 'relative',
            zIndex: 1,
          },
        }}
      >
        <Stack
          id="onboarding-stage"
          align="center"
          gapPx={0}
          style={{
            layout: {
              width: pct(100),
              minHeight: pct(100),
              padding: insets(8, stagePadX, 24, stagePadX),
            },
          }}
        >
          <Box ariaHidden style={{ layout: { flexGrow: 1, minHeight: px(12) } }} />

          <Box
            id="onboarding-card"
            semantic="section"
            style={{
              layout: {
                position: 'relative',
                display: 'flex',
                direction: 'column',
                width: pct(100),
                maxWidth: px(maxWidthPx),
                padding: insets(cardPadY, cardPadX),
                overflow: 'hidden',
                flexShrink: 0,
              },
              material: new SolidMaterial(colorToken('card')),
              border: { width: 1, color: colorToken('border') },
              corners: corners(26),
              shadows: [
                {
                  offsetX: 0,
                  offsetY: 18,
                  blurRadius: 44,
                  color: dark ? rgba(0, 0, 0, 0.36) : rgba(0, 0, 0, 0.08),
                },
              ],
            }}
          >
            {children}
            {!viewport.reducedTransparency && (
              <GlassRim preset="card" radiusPx={25} opacity={dark ? 0.56 : 0.44} />
            )}
          </Box>

          {footerNote && (
            <Row
              align="center"
              justify="center"
              gapPx={6}
              style={{
                layout: {
                  width: pct(100),
                  maxWidth: px(maxWidthPx),
                  padding: insets(14, 12, 0, 12),
                  flexShrink: 0,
                },
              }}
            >
              <UiIcon name="shield-check" size={13} />
              <Text
                size={11.5}
                tone="muted"
                style={{ typography: { size: 11.5, align: 'center', lineHeight: 1.4 } }}
              >
                {footerNote}
              </Text>
            </Row>
          )}

          <Box ariaHidden style={{ layout: { flexGrow: 1, minHeight: px(28) } }} />
        </Stack>
      </ScrollView>
    </Box>
  );
}

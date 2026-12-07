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
import { resolveWindowChromeSafeArea } from '../../tokens/chrome.js';
import { UiIcon } from '../icon.js';
import {
  ONBOARDING_CARD_MOTION,
  ONBOARDING_CONTENT_MOTION,
  ONBOARDING_FOOTER_MOTION,
  ONBOARDING_GLOW_MOTION,
  ONBOARDING_TOPBAR_MOTION,
} from './motion.js';
import type { OnboardingShellProps } from './types.js';

/**
 * Full-window adaptive onboarding & home-connection layout frame.
 * Adapts safe-area clearance across macOS (`left`), YuzuOS/Kiwi Linux (`left`),
 * Windows/Linux right-caption overlays (`right`), standard external-titlebar OSes & tiling WMs
 * (`none`), fullscreen, and narrow viewports, with smooth entrance & view transitions.
 */
export function OnboardingShell({
  maxWidthPx = 540,
  contentKey,
  windowControls,
  trafficLights = false,
  fullscreen = false,
  safeArea,
  topLeading,
  topTrailing,
  footerNote,
  children,
}: OnboardingShellProps) {
  const { theme, viewport } = useHausUi();
  const dark = theme.mode === 'dark';
  const compact = viewport.width <= 680;
  const narrow = viewport.width <= 500;
  const chrome = resolveWindowChromeSafeArea({
    windowControls,
    trafficLights,
    fullscreen,
    compact,
    narrow,
    safeArea,
  });
  const stagePadX = narrow ? 14 : compact ? 20 : 36;
  const cardPadY = narrow ? 18 : compact ? 20 : 24;
  const cardPadX = narrow ? 16 : compact ? 20 : 28;

  return (
    <Box
      id="onboarding-shell"
      dataAttrs={{ 'data-window-controls': chrome.controls }}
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
          motion={ONBOARDING_GLOW_MOTION}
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
        motion={ONBOARDING_TOPBAR_MOTION}
        align="center"
        justify="between"
        gapPx={10}
        wrap={narrow}
        style={{
          layout: {
            width: pct(100),
            minHeight: px(chrome.topBarHeightPx),
            flexShrink: 0,
            padding: insets(chrome.topInsetPx, chrome.rightInsetPx, 8, chrome.leftInsetPx),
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
              padding: insets(8, stagePadX, Math.max(24, chrome.bottomInsetPx + 20), stagePadX),
            },
          }}
        >
          <Box ariaHidden style={{ layout: { flexGrow: 1, minHeight: px(12) } }} />

          <Box
            id="onboarding-card"
            semantic="section"
            motion={ONBOARDING_CARD_MOTION}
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
            {contentKey ? (
              <Box
                key={contentKey}
                motion={ONBOARDING_CONTENT_MOTION}
                style={{ layout: { width: pct(100), display: 'flex', direction: 'column' } }}
              >
                {children}
              </Box>
            ) : (
              children
            )}
            {!viewport.reducedTransparency && (
              <GlassRim preset="card" radiusPx={25} opacity={dark ? 0.56 : 0.44} />
            )}
          </Box>

          {footerNote && (
            <Row
              motion={ONBOARDING_FOOTER_MOTION}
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

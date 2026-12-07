/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import { colorToken, insets, pct, px } from '../ir/geometry.js';
import { SolidMaterial } from '../ir/materials.js';
import { Row, ScrollView, Stack, Text } from '../primitives/elements.js';
import { SCROLL_SHADOW_PRESETS } from '../renderers/scroll-shadow.js';
import {
  resolveWindowChromeSafeArea,
  type DesktopWindowControlsMode,
  type SafeAreaInsets,
} from '../tokens/chrome.js';
import { UiIcon } from './icon.js';

export function CompactDashboard({
  title,
  actions,
  windowControls,
  trafficLights = false,
  fullscreen = false,
  safeArea,
  children,
}: {
  readonly title: string;
  readonly actions?: ReactNode;
  readonly windowControls?: DesktopWindowControlsMode;
  readonly trafficLights?: boolean;
  readonly fullscreen?: boolean;
  readonly safeArea?: SafeAreaInsets;
  readonly children: ReactNode;
}) {
  const chrome = resolveWindowChromeSafeArea({
    windowControls,
    trafficLights,
    fullscreen,
    safeArea,
  });
  const padLeft =
    chrome.controls === 'left' ? chrome.leftInsetPx : Math.max(22, chrome.leftInsetPx);
  const padRight =
    chrome.controls === 'right' ? chrome.rightInsetPx : Math.max(22, chrome.rightInsetPx);
  const padTop = chrome.controls === 'none' ? Math.max(22, chrome.topInsetPx) : 16;

  return (
    <Stack
      gapPx={0}
      style={{
        layout: { width: pct(100), height: pct(100) },
        material: new SolidMaterial(colorToken('canvas')),
      }}
    >
      <Row
        gapPx={10}
        align="center"
        justify="between"
        style={{
          layout: {
            minHeight: px(chrome.controls === 'none' ? 64 : chrome.topBarHeightPx),
            padding: insets(padTop, padRight, 16, padLeft),
          },
        }}
      >
        <Row gapPx={10} role="heading" ariaLevel={1}>
          <UiIcon name="house" size={22} />
          <Text tone="primary" size={22} weight={600}>
            {title}
          </Text>
        </Row>
        {actions}
      </Row>
      <ScrollView
        orientation="vertical"
        shadowSizePx={SCROLL_SHADOW_PRESETS.main}
        style={{
          layout: {
            flexGrow: 1,
            minHeight: px(0),
            direction: 'column',
            gap: px(8),
            padding: insets(0, 22, Math.max(22, chrome.bottomInsetPx + 16), 22),
          },
        }}
      >
        {children}
      </ScrollView>
    </Stack>
  );
}

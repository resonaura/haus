/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CameraRecordingCalendar } from '../../src/components/cameras/calendar.js';
import { CameraViewMode, CameraViewPicker } from '../../src/components/cameras/chrome.js';
import { CameraToolbar } from '../../src/components/cameras/toolbar.js';
import { DEFAULT_LIQUID_GLASS_SETTINGS } from '../../src/ir/liquid-glass-shader.js';
import { HausUiProvider } from '../../src/primitives/index.js';
import { NativeIrHostAdapter } from '../../src/renderers/native-host.js';

function renderNative(child: React.ReactElement, reducedTransparency = false) {
  const host = new NativeIrHostAdapter();
  renderToStaticMarkup(
    <HausUiProvider
      host={host}
      mode="dark"
      reducedTransparency={reducedTransparency}
      liquidGlass={{ ...DEFAULT_LIQUID_GLASS_SETTINGS, blurPx: 8 }}
    >
      {child}
    </HausUiProvider>,
  );
  return host.takeRecords();
}

it('renders one optical glass surface per camera group, with only a 5% tint', () => {
  for (const child of [
    <CameraToolbar
      fill
      muted
      onToggleFill={() => undefined}
      onToggleMute={() => undefined}
      onToggleFullscreen={() => undefined}
    />,
    <CameraRecordingCalendar
      day="2026-12-03"
      today="2026-12-03"
      markedDays={new Set()}
      onChange={() => undefined}
    />,
  ]) {
    const records = renderNative(child);
    const surfaces = records.filter((record) => record.node.paint.fillKind === 'shader');
    expect(surfaces).toHaveLength(1);
    const surface = surfaces[0];
    expect(surface?.shaders[0]?.shaderId).toBe('haus.liquid-glass.v1');
    expect(surface?.node.paint.shaderUniforms?.tintOpacity).toEqual({ type: 'f32', value: 0.05 });
    expect(surface?.node.paint.shaderUniforms?.blurRadius).toEqual({ type: 'f32', value: 8 });
    const buttons = records.filter((record) => record.kind === 'button');
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      expect(button.node.layout.height).toEqual({ kind: 'px', value: 40 });
      expect(button.node.layout.flexShrink).toBe(0);
      expect(button.node.paint.fillColorRgba[3]).toBe(0);
      expect(button.node.paint.borderWidthPx).toBe(0);
    }
  }
});

it('gives camera Live/Events the optical material and a full-height hit area', () => {
  const records = renderNative(
    <CameraViewPicker view={CameraViewMode.Live} onChange={() => undefined} />,
  );
  const track = records.find((record) => record.node.id === 'camera-modal-tabs');
  expect(track?.node.layout.height).toEqual({ kind: 'px', value: 40 });
  expect(track?.node.paint.fillKind).toBe('shader');
  expect(track?.node.paint.shaderUniforms?.tintOpacity).toEqual({ type: 'f32', value: 0.05 });
  expect(
    records.find((record) => record.node.id === 'camera-view-events')?.node.layout.height,
  ).toEqual({ kind: 'px', value: 40 });
});

it('keeps reduced-transparency camera controls opaque without running the glass shader', () => {
  const records = renderNative(<CameraToolbar fill onToggleFill={() => undefined} />, true);
  expect(records.some((record) => record.node.paint.fillKind === 'shader')).toBe(false);
  const group = records.find((record) => record.props.role === 'group');
  expect(group?.node.paint.fillColorRgba[3]).toBe(1);
});

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  Button,
  Combobox,
  createHausUiTheme,
  DEFAULT_VIEWPORT,
  HAUS_DOM_SCROLL_SHADOW_CSS,
  HausUiProvider,
  Select,
  UiNode,
} from '../../src/index.js';
import { GpuiPopover } from '../../src/gpui/popover.js';
import { GPUIX_CONTENT_HOST } from '../../src/gpui/index.js';
import { styleFor } from '../../src/gpui/style.js';
import { PickerPopover } from '../../src/primitives/kit/picker/menu.js';
import { DOM_HOST_ADAPTER } from '../../src/renderers/dom-host.js';
import { computePopoverPosition } from '../../src/renderers/dom-popover.js';
import type {
  HostGlassRimProps,
  HostPopoverProps,
  HostPressableProps,
  HostScrollViewProps,
} from '../../src/renderers/host.js';
import { NativeIrHostAdapter } from '../../src/renderers/native-host.js';
import { compileStyleToReactCss } from '../../src/renderers/react-dom.js';
import type { PersistentBarGlassConfig } from '../../src/ir/liquid-glass-shader.js';

const h = React.createElement;

class PickerCaptureHost extends NativeIrHostAdapter {
  readonly buttons: HostPressableProps[] = [];
  readonly popovers: HostPopoverProps[] = [];
  readonly scrollViews: HostScrollViewProps[] = [];
  readonly rims: HostGlassRimProps[] = [];

  override renderPressable(
    props: HostPressableProps,
    context: Parameters<NativeIrHostAdapter['renderPressable']>[1],
  ) {
    this.buttons.push(props);
    return super.renderPressable(props, context);
  }

  renderPopover(props: HostPopoverProps) {
    this.popovers.push(props);
    return h(
      'div',
      { 'data-captured-popover': props.id ?? 'anon' },
      props.trigger,
      props.open ? props.children : null,
    );
  }

  override renderScrollView(
    props: HostScrollViewProps,
    context: Parameters<NativeIrHostAdapter['renderScrollView']>[1],
  ) {
    this.scrollViews.push(props);
    return super.renderScrollView(props, context);
  }

  renderGlassRim(props: HostGlassRimProps) {
    this.rims.push(props);
    return null;
  }
}

function captureWithHost(
  element: React.ReactElement,
  options: {
    readonly mode?: 'dark' | 'light';
    readonly reducedTransparency?: boolean;
    readonly liquidGlass?: PersistentBarGlassConfig;
  } = {},
) {
  const host = new PickerCaptureHost();
  renderToStaticMarkup(
    h(
      HausUiProvider,
      {
        mode: options.mode ?? 'dark',
        host,
        reducedTransparency: options.reducedTransparency,
        liquidGlass: options.liquidGlass,
      },
      element,
    ),
  );
  return host;
}

type MockRenderCtx = Parameters<typeof compileStyleToReactCss>[1] &
  Parameters<NonNullable<typeof GPUIX_CONTENT_HOST.renderPopover>>[1];

function makeRenderCtx(
  mode: 'dark' | 'light' = 'dark',
  liquidGlass?: PersistentBarGlassConfig,
): MockRenderCtx {
  return {
    theme: createHausUiTheme(mode),
    viewport: DEFAULT_VIEWPORT,
    liquidGlass,
    shaderRegistry: { get: () => undefined },
  } as unknown as MockRenderCtx;
}

describe('Combobox and Select Liquid Glass, ScrollShadow, adaptive placement, and enter/exit presence', () => {
  it('matches <Button variant="glass"> optics with light white and dark gray Apple tints and zero shadows', () => {
    const settings: PersistentBarGlassConfig = {
      enabled: true,
      blurPx: 14,
      refractionStrength: 0.72,
    };

    for (const mode of ['dark', 'light'] as const) {
      const expectedTintColor = mode === 'dark' ? 'rgb(26, 26, 26)' : 'rgb(255, 255, 255)';
      const expectedTintOpacity = 0.84;
      const expectedCssBg =
        mode === 'dark' ? 'rgba(26, 26, 26, 0.84)' : 'rgba(255, 255, 255, 0.84)';

      for (const liquidGlass of [undefined, settings] as const) {
        const btnHost = captureWithHost(h(Button, { variant: 'glass' }, 'Glass'), {
          mode,
          liquidGlass,
        });
        const buttonStyle = btnHost.buttons[0]!.style;
        const selectHost = captureWithHost(
          h(Select, {
            id: 'glass-select',
            open: true,
            value: 'one',
            items: [{ value: 'one', label: 'One' }],
          }),
          { mode, liquidGlass },
        );
        const comboHost = captureWithHost(
          h(Combobox, {
            id: 'glass-combo',
            open: true,
            value: 'one',
            items: [{ value: 'one', label: 'One' }],
          }),
          { mode, liquidGlass },
        );

        const btnIr = new UiNode({ kind: 'button', style: buttonStyle }).toIR().style;
        const renderCtx = makeRenderCtx(mode, liquidGlass);
        const btnCss = compileStyleToReactCss(buttonStyle!, renderCtx).style;
        const btnGpui = styleFor(buttonStyle, renderCtx);
        const {
          cornerRadius: btnCornerRadius,
          tintColor: _btnTint,
          tintOpacity: _btnTintOpacity,
          ...btnOptics
        } = btnGpui.liquidGlass!;
        expect(btnCornerRadius).toBe(999);

        for (const pickerHost of [selectHost, comboHost]) {
          const popover = pickerHost.popovers[0]!;
          const popoverIr = new UiNode({ kind: 'box', style: popover.surfaceStyle }).toIR().style;
          expect(popoverIr.border).toEqual(btnIr.border);
          expect(popoverIr.shadows).toEqual([]);

          const popCss = compileStyleToReactCss(popover.surfaceStyle, renderCtx).style;
          expect(popCss.backgroundColor).toBe(expectedCssBg);
          expect(popCss.backdropFilter).toBe(btnCss.backdropFilter);
          expect(popCss.boxShadow).toBeUndefined();

          const popGpui = styleFor(popover.surfaceStyle, renderCtx);
          expect(popGpui.backgroundColor).toBeUndefined();
          expect(popGpui.boxShadow).toBeUndefined();
          expect(popGpui.liquidGlass).toMatchObject({
            ...btnOptics,
            cornerRadius: 15.77,
            tintColor: expectedTintColor,
            tintOpacity: expectedTintOpacity,
            nativeRim: true,
          });
          expect(pickerHost.rims).toContainEqual({
            preset: 'control',
            radiusPx: 20,
            opacity: 0.14,
          });
        }
      }
    }

    // Minimal system blur is boosted ONLY for picker popovers so the center stays frosted; Button is unchanged.
    const minimalGlass: PersistentBarGlassConfig = { enabled: true, blurPx: 2 };
    const minimalBtn = captureWithHost(h(Button, { variant: 'glass' }, 'Glass'), {
      liquidGlass: minimalGlass,
    });
    const minimalSelect = captureWithHost(
      h(Select, {
        id: 'min-blur-select',
        open: true,
        value: 'one',
        items: [{ value: 'one', label: 'One' }],
      }),
      { liquidGlass: minimalGlass },
    );
    const minCtx = makeRenderCtx('dark', minimalGlass);
    expect(styleFor(minimalBtn.buttons[0]!.style, minCtx).liquidGlass?.blurRadius).toBe(1);
    expect(styleFor(minimalSelect.popovers[0]!.surfaceStyle, minCtx).liquidGlass?.blurRadius).toBe(
      6,
    );

    const domSelectHtml = renderToStaticMarkup(
      h(
        HausUiProvider,
        { mode: 'dark', host: DOM_HOST_ADAPTER },
        h(Select, {
          id: 'dom-select',
          open: true,
          value: 'one',
          items: [{ value: 'one', label: 'One' }],
        }),
      ),
    );
    expect(domSelectHtml).toContain('id="dom-select-popover"');
    expect(domSelectHtml).toContain('data-haus-kind="popover"');
    expect(domSelectHtml).toContain('background-color:rgba(26, 26, 26, 0.84)');
    expect(domSelectHtml).toContain('backdrop-filter:blur(');
    expect(domSelectHtml).not.toMatch(/id="dom-select-popover"[^>]*box-shadow/);

    // reducedTransparency disables GlassRim on picker surface just like <Button variant="glass">.
    const opaqueHost = captureWithHost(
      h(Select, {
        id: 'opaque-select',
        open: true,
        value: 'one',
        items: [{ value: 'one', label: 'One' }],
      }),
      { reducedTransparency: true },
    );
    expect(opaqueHost.rims).toHaveLength(0);
    const opaqueMaterial = new UiNode({
      kind: 'box',
      style: opaqueHost.popovers[0]!.surfaceStyle,
    }).toIR().style.material;
    expect(opaqueMaterial?.kind).toBe('solid');
  });

  it('configures smooth multi-stop gradient-masked ScrollView inside Combobox and Select', () => {
    expect(HAUS_DOM_SCROLL_SHADOW_CSS).toContain('transparent 0px');
    expect(HAUS_DOM_SCROLL_SHADOW_CSS).toContain('rgb(0 0 0 / 0.16)');
    expect(HAUS_DOM_SCROLL_SHADOW_CSS).toContain('rgb(0 0 0 / 0.84)');

    for (const element of [
      h(Select, {
        id: 'ss-select',
        open: true,
        value: 'a',
        items: [
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
        ],
      }),
      h(Combobox, {
        id: 'ss-combo',
        open: true,
        value: 'a',
        items: [
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
        ],
      }),
    ]) {
      const host = captureWithHost(element);
      expect(host.scrollViews[0]).toMatchObject({
        orientation: 'vertical',
        shadowSizePx: 24,
        transitionMs: 180,
        hideScrollBar: true,
      });
    }

    const domComboHtml = renderToStaticMarkup(
      h(
        HausUiProvider,
        { mode: 'dark', host: DOM_HOST_ADAPTER },
        h(Combobox, {
          id: 'dom-ss-combo',
          open: true,
          value: 'a',
          items: [
            { value: 'a', label: 'Alpha' },
            { value: 'b', label: 'Beta' },
          ],
        }),
      ),
    );
    expect(domComboHtml).toContain('data-haus-scroll-shadow="true"');
    expect(domComboHtml).toContain('data-orientation="vertical"');
    expect(domComboHtml).toContain('--haus-ss-duration:180ms');
    expect(domComboHtml).toContain('scrollbar-width:none');
  });

  it('places popover above or below trigger based on space and drives symmetric exit transforms', () => {
    const belowPlacement = computePopoverPosition({
      anchor: { top: 40, left: 32, right: 252, bottom: 80, width: 220, height: 40 },
      surface: { width: 240, height: 220 },
      viewport: { width: 1280, height: 800 },
      placement: 'bottom',
      align: 'start',
    });
    expect(belowPlacement.placement).toBe('bottom');
    expect(belowPlacement.top).toBe(88);

    // `more-space` chooses whichever side has strictly more space in the viewport, even if surface
    // height could still fit on the smaller side.
    const moreSpaceAbove = computePopoverPosition({
      anchor: { top: 460, left: 32, right: 252, bottom: 500, width: 220, height: 40 },
      surface: { width: 240, height: 180 },
      viewport: { width: 1280, height: 800 },
      placement: 'bottom',
      placementStrategy: 'more-space',
      align: 'start',
    });
    expect(moreSpaceAbove.placement).toBe('top');
    expect(moreSpaceAbove.top).toBe(460 - 8 - 180);

    const moreSpaceBelow = computePopoverPosition({
      anchor: { top: 200, left: 32, right: 252, bottom: 240, width: 220, height: 40 },
      surface: { width: 240, height: 180 },
      viewport: { width: 1280, height: 800 },
      placement: 'bottom',
      placementStrategy: 'more-space',
      align: 'start',
    });
    expect(moreSpaceBelow.placement).toBe('bottom');
    expect(moreSpaceBelow.top).toBe(248);

    // During exit transition (`open={false}` while `shown={true}`), surface remains mounted, fades,
    // transforms toward the anchor, disables pointer-events, and renders `data-closing="true"`.
    const closingHost = captureWithHost(
      h(PickerPopover, {
        baseId: 'exit-picker',
        open: false,
        shown: true,
        progress: 0.45,
        minWidth: 220,
        trigger: h('span', null, 'Trigger'),
        onOpenChange: vi.fn(),
        children: h('span', null, 'Option'),
      }),
    );
    const closingPopover = closingHost.popovers[0];
    expect(closingPopover).toMatchObject({ open: true, closing: true });
    expect(closingPopover?.surfaceStyle.opacity).toBe(0.45);
    expect(closingPopover?.surfaceStyle.pointerEvents).toBe('none');
    expect(closingPopover?.surfaceStyle.transform).toMatchObject({
      scale: 0.945,
      translateY: -3.3,
      originX: 0.5,
      originY: 0,
    });

    const closingDomHtml = renderToStaticMarkup(
      h(
        HausUiProvider,
        { mode: 'dark', host: DOM_HOST_ADAPTER },
        h(PickerPopover, {
          baseId: 'exit-dom-picker',
          open: false,
          shown: true,
          progress: 0.5,
          minWidth: 220,
          trigger: h('button', { type: 'button' }, 'Trigger'),
          onOpenChange: vi.fn(),
          children: h('span', null, 'Option'),
        }),
      ),
    );
    expect(closingDomHtml).toContain('data-closing="true"');
    expect(closingDomHtml).toContain('pointer-events:none');
    expect(closingDomHtml).toContain('opacity:0.5');
  });

  it('renders transparent <anchored> wrapper in GpuiPopover with no #1A1A1A backing and respects closing occlusion', () => {
    const renderCtx = makeRenderCtx('dark');
    const renderPopoverMarkup = (closing: boolean, surfaceStyle: Record<string, unknown>) =>
      renderToStaticMarkup(
        h(GpuiPopover, {
          id: 'gpui-pop',
          open: true,
          closing,
          placement: closing ? 'top' : 'bottom',
          onOpenChange: () => undefined,
          anchorStyle: {},
          surfaceStyle,
          trigger: h('span', null, 'T'),
          children: h('span', null, 'Menu'),
          context: renderCtx,
        }),
      );

    const openMarkup = renderPopoverMarkup(false, { shadows: [], opacity: 1 });
    expect(openMarkup).toContain('<anchored');
    expect(openMarkup).toContain('background-color:transparent');
    expect(openMarkup).not.toContain('#1A1A1A');
    expect(openMarkup).not.toContain('box-shadow');

    const closingMarkup = renderPopoverMarkup(true, {
      shadows: [],
      opacity: 0.4,
      pointerEvents: 'none',
    });
    expect(closingMarkup).toContain('<anchored');
    expect(closingMarkup).toContain('opacity:0.4');
    expect(closingMarkup).not.toContain('#1A1A1A');
    expect(closingMarkup).toMatch(/role="dialog"[^>]*style="[^"]*pointer-events:none/);
    expect(closingMarkup).not.toMatch(/role="dialog"[^>]*style="[^"]*opacity:/);
  });
});

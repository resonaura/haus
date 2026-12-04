/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Button, HausButton, HausUiProvider, Text, ToolbarGroup } from '../../src/index.js';
import {
  GlassWithinContext,
  ModalControlSizeContext,
} from '../../src/primitives/kit/controllable.js';
import type { RenderContext } from '../../src/renderers/contract.js';
import type { HostGlassRimProps, HostPressableProps } from '../../src/renderers/host.js';
import { NativeIrHostAdapter } from '../../src/renderers/native-host.js';

class CaptureHost extends NativeIrHostAdapter {
  readonly buttons: HostPressableProps[] = [];
  readonly rims: HostGlassRimProps[] = [];

  override renderPressable(props: HostPressableProps, context: RenderContext) {
    this.buttons.push(props);
    return super.renderPressable(props, context);
  }

  renderGlassRim(props: HostGlassRimProps) {
    this.rims.push(props);
    return null;
  }
}

function render(child: React.ReactNode, reducedTransparency = false) {
  const host = new CaptureHost();
  renderToStaticMarkup(
    <HausUiProvider
      host={host}
      mode="dark"
      reducedTransparency={reducedTransparency}
      liquidGlass={{ enabled: true, blurPx: 9, refractionStrength: 0.7 }}
    >
      {child}
    </HausUiProvider>,
  );
  return { host, records: host.takeRecords() };
}

it('gives HausButton the kit dimensions, materials and content for every supported variant', () => {
  for (const variant of ['glass', 'filled', 'plain'] as const) {
    const legacy = render(<HausButton variant={variant} label="Connect" fullWidth />);
    const kit = render(
      <Button variant={variant} fullWidth aria-label="Connect">
        Connect
      </Button>,
    );
    expect(legacy.records).toEqual(kit.records);
    expect(legacy.records.find((r) => r.kind === 'button')?.node.layout.height).toEqual({
      kind: 'px',
      value: 40,
    });
    expect(legacy.records.filter((r) => r.node.layout.width?.kind === 'percent')).toHaveLength(2);
  }
});

it('transitions only the surface on hover and respects reduced motion', () => {
  const markup = (reducedMotion: boolean) =>
    renderToStaticMarkup(
      <HausUiProvider mode="dark" viewport={{ reducedMotion }}>
        <HausButton label="Hover" />
      </HausUiProvider>,
    );
  expect(markup(false)).toContain('background-color 160ms');
  expect(markup(true)).not.toContain('background-color 160ms');
});

it('uses untinted camera optics even inside a modal, with the same rim; coloured/plain controls have no glass', () => {
  const glass = render(
    <GlassWithinContext.Provider value={true}>
      <Button variant="glass">Glass</Button>
    </GlassWithinContext.Provider>,
  );
  const paint = glass.records.find((r) => r.kind === 'button')?.node.paint;
  expect(paint?.fillKind).toBe('shader');
  expect(paint?.shaderUniforms?.tintOpacity).toEqual({ type: 'f32', value: 0 });
  expect(paint?.shaderUniforms?.blurRadius).toEqual({ type: 'f32', value: 9 });
  expect(paint?.shaderUniforms?.refractionStrength).toEqual({ type: 'f32', value: 0.7 });
  expect(glass.host.rims).toEqual([{ preset: 'pill', radiusPx: 20, opacity: 0.6 }]);
  for (const child of [
    <Button variant="filled">Filled</Button>,
    <Button destructive>Delete</Button>,
  ]) {
    const result = render(child);
    expect(result.records.some((r) => r.node.paint.fillKind === 'shader')).toBe(false);
    expect(result.host.rims).toHaveLength(0);
  }
  const plain = render(<HausButton label="Default plain" />);
  expect(plain.records.find((r) => r.kind === 'button')?.props.dataVariant).toBe('plain');
  expect(plain.records.some((r) => r.node.paint.fillKind === 'shader')).toBe(false);
  expect(plain.host.rims).toEqual([{ preset: 'pill', radiusPx: 20, opacity: 0.42 }]);
  expect(plain.records.find((r) => r.kind === 'button')?.node.paint.fillColorRgba[3]).toBeCloseTo(
    0.1,
  );
  const group = render(
    <ToolbarGroup>
      <Button variant="plain">Grouped</Button>
    </ToolbarGroup>,
  );
  expect(group.records.find((r) => r.kind === 'button')?.node.paint.fillColorRgba[3]).toBe(0);
  const opaque = render(<Button variant="glass">Accessible</Button>, true);
  expect(opaque.records.find((r) => r.kind === 'button')?.node.paint.fillColorRgba[3]).toBe(1);
  expect(opaque.host.rims).toHaveLength(0);
});

it('preserves form/ref/accessibility props and icon geometry, and blocks callbacks while pending', () => {
  const ref = React.createRef<unknown>();
  const onClick = vi.fn(),
    onPress = vi.fn();
  const active = render(
    <ModalControlSizeContext.Provider value="sm">
      <HausButton
        label="Save"
        aria-expanded
        aria-controls="options"
        ref={ref}
        type="submit"
        form="settings"
        isIconOnly
        deviceAction="on"
        onClick={onClick}
        onPress={onPress}
      >
        <Text>+</Text>
      </HausButton>
    </ModalControlSizeContext.Provider>,
  );
  const button = active.host.buttons[0];
  expect(button).toMatchObject({
    type: 'submit',
    form: 'settings',
    ariaLabel: 'Save',
    ariaExpanded: true,
    ariaControls: 'options',
    pressableRef: ref,
    deviceAction: 'on',
    disabled: false,
  });
  const layout = active.records.find((r) => r.kind === 'button')?.node.layout;
  expect(layout?.height).toEqual({ kind: 'px', value: 28 });
  expect(layout?.width).toEqual({ kind: 'px', value: 28 });
  button?.onActivate?.({ source: 'programmatic' });
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(onPress).toHaveBeenCalledTimes(1);
  for (const props of [
    { isPending: true, disabled: false },
    { isDisabled: true },
    { loading: true },
  ]) {
    const busy = render(<HausButton {...props} label="Save" onClick={onClick} onPress={onPress} />);
    expect(busy.host.buttons[0]?.disabled).toBe(true);
    busy.host.buttons[0]?.onActivate?.({ source: 'pointer' });
  }
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(onPress).toHaveBeenCalledTimes(1);
});

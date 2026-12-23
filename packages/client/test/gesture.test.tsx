// @vitest-environment happy-dom
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** E04 on the screen: a control stays under the finger while its device goes on reporting. */

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ClimateModalPanel,
  HueSaturationField,
  VerticalBrightnessControl,
} from '@haus/ui/components';
import { KgxUiProvider } from '@kgx/ui';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let container: HTMLDivElement;
let root: Root;
let sent: unknown[];
let width = 390;
beforeEach(() => {
  sent = [];
  width = 390;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  HTMLElement.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 200, 200);
  // Synthetic pointers cannot be captured.
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLElement.prototype.releasePointerCapture = () => undefined;
  HTMLElement.prototype.hasPointerCapture = () => false;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const show = (node: ReactNode) =>
  act(() =>
    root.render(
      <KgxUiProvider viewportWidth={width} viewportHeight={844}>
        {node}
      </KgxUiProvider>,
    ),
  );
const finger = (target: Element | null, type: string, at: { x?: number; y?: number }, id = 1) =>
  act(
    () =>
      void target?.dispatchEvent(
        new PointerEvent(`pointer${type}`, {
          bubbles: true,
          cancelable: true,
          pointerId: id,
          button: 0,
          buttons: type === 'up' ? 0 : 1,
          clientX: at.x ?? 0,
          clientY: at.y ?? 0,
        }),
      ),
  );

describe('the brightness of a lamp', () => {
  const lamp = (brightnessPct: number, disabled = false) =>
    show(
      <VerticalBrightnessControl
        id="lamp"
        isOn
        brightnessPct={brightnessPct}
        appearanceRgb={[255, 220, 180]}
        canToggle
        canDim
        disabled={disabled}
        onCommitBrightness={(value) => sent.push(value)}
      />,
    );
  const slider = () => container.querySelector('[role="slider"]');
  const shown = () => slider()?.getAttribute('aria-valuenow');

  it('stays under the finger through reports and a turned phone, and is sent once', () => {
    lamp(20);
    finger(slider(), 'down', { y: 100 });
    expect(shown()).toBe('50');
    lamp(35);
    expect(shown()).toBe('50');
    finger(slider(), 'move', { y: 60 });
    width = 844;
    lamp(36);
    expect(shown()).toBe('70');
    finger(slider(), 'up', { y: 40 });
    expect(sent).toEqual([80]);
  });

  it('shows what the lamp says once the finger is gone', () => {
    lamp(20);
    finger(slider(), 'down', { y: 100 });
    lamp(35);
    finger(slider(), 'up', { y: 100 });
    expect(shown()).toBe('35');
    lamp(50);
    expect(shown()).toBe('50');
  });

  it('lets go and sends nothing when the hub is lost under the finger, and works again after', () => {
    lamp(20);
    finger(slider(), 'down', { y: 100 });
    lamp(20, true);
    expect(shown()).toBe('20');
    finger(slider(), 'up', { y: 40 });
    lamp(20);
    finger(slider(), 'move', { y: 10 });
    expect(shown()).toBe('20');
    expect(sent).toEqual([]);
    finger(slider(), 'down', { y: 100 });
    finger(slider(), 'up', { y: 100 });
    expect(sent).toEqual([50]);
  });

  it('sends nothing when the system takes the finger away, and does not hear a second one', () => {
    lamp(20);
    finger(slider(), 'down', { y: 100 });
    finger(slider(), 'down', { y: 10 }, 2);
    finger(slider(), 'up', { y: 10 }, 2);
    expect(shown()).toBe('50');
    finger(slider(), 'cancel', { y: 100 });
    expect(shown()).toBe('20');
    expect(sent).toEqual([]);
  });
});

it('keeps a colour under the finger as well', () => {
  const field = (hue: number) =>
    show(
      <HueSaturationField
        id="colour"
        hue={hue}
        saturation={50}
        disabled={false}
        onCommitHs={(nextHue, saturation) => sent.push([nextHue, saturation])}
      />,
    );
  const surface = () => container.querySelector('[role="slider"]');
  field(10);
  finger(surface(), 'down', { x: 100, y: 100 });
  const under = surface()?.getAttribute('aria-label');
  field(90);
  expect(surface()?.getAttribute('aria-label')).toBe(under);
  finger(surface(), 'up', { x: 100, y: 100 });
  expect(sent).toHaveLength(1);
});

describe('the target of a thermostat', () => {
  const thermostat = (targetTemp: number, disabled = false) =>
    show(
      <ClimateModalPanel
        idPrefix="hall"
        mode="heat"
        modes={[{ value: 'heat', label: 'Heat' }]}
        targetTemp={targetTemp}
        minTemp={10}
        maxTemp={30}
        step={0.5}
        unit="°"
        ranged={false}
        canSetTemperature
        disabled={disabled}
        onTargetTemp={(value) => sent.push(value)}
      />,
    );
  const slider = () => container.querySelector<HTMLInputElement>('input[type="range"]');

  it('stays under the finger, keeps the focus and is sent once', () => {
    thermostat(20);
    finger(slider(), 'down', { x: 100 });
    const under = slider()?.value;
    thermostat(21);
    expect(slider()?.value).toBe(under);
    width = 844;
    thermostat(21.5);
    expect(document.activeElement).toBe(slider());
    finger(slider(), 'up', { x: 180 });
    expect(sent).toHaveLength(1);
    expect(slider()?.value).toBe('21.5');
  });

  it('sends nothing for a gesture that the system took away or a hub that is gone', () => {
    thermostat(20);
    finger(slider(), 'down', { x: 180 });
    finger(slider(), 'cancel', { x: 180 });
    expect(slider()?.value).toBe('20');
    finger(slider(), 'down', { x: 180 });
    thermostat(20, true);
    finger(slider(), 'up', { x: 180 });
    expect(slider()?.value).toBe('20');
    expect(sent).toEqual([]);
  });
});

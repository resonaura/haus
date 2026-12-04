/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { expect, it } from 'vitest';
import { CameraChromeContrast } from '../../src/components/cameras/chrome/contrast.js';
import type { HostPixelSample } from '../../src/renderers/host-media.js';

function frame(bright: boolean | 'right', format: 'rgba' | 'bgra' = 'rgba'): HostPixelSample {
  const pixels = new Uint8Array(128 * 72 * 4);
  for (let y = 0; y < 72; y++)
    for (let x = 0; x < 128; x++) {
      const p = (y * 128 + x) * 4;
      const value = bright === true || (bright === 'right' && x > 64) ? 250 : 10;
      pixels[p] = pixels[p + 1] = pixels[p + 2] = value;
      pixels[p + 3] = 255;
    }
  return { width: 128, height: 72, pixels, format };
}

function controller() {
  const controller = new CameraChromeContrast();
  controller.setSize({ width: 1200, height: 675 });
  controller.setRegion('view', { x: 24, y: 20, width: 180, height: 40 });
  controller.setRegion('date', { x: 500, y: 20, width: 200, height: 40 });
  controller.setRegion('tools', { x: 896, y: 20, width: 124, height: 40 });
  return controller;
}

it('chooses black ink locally under bright controls while retaining white ink on the dark side', () => {
  const c = controller();
  c.sample(Symbol(), frame('right'), 'cover', false, 0);
  expect(c.isDark('view')).toBe(false);
  expect(c.isDark('tools')).toBe(true);
});

it('keeps analysing changing frames, throttles at 4 Hz and rejects one-frame flashes', () => {
  const c = controller(),
    source = Symbol();
  c.sample(source, frame(true), 'cover', false, 0);
  expect(c.isDark('tools')).toBe(true);
  c.sample(source, frame(false), 'cover', false, 100);
  expect(c.isDark('tools')).toBe(true);
  c.sample(source, frame(false), 'cover', false, 250);
  c.sample(source, frame(true), 'cover', false, 500);
  expect(c.isDark('tools')).toBe(true);
  c.sample(source, frame(false), 'cover', false, 750);
  c.sample(source, frame(false), 'cover', false, 1000);
  expect(c.isDark('tools')).toBe(false);
  c.sample(source, frame(true), 'cover', false, 1250);
  c.sample(source, frame(true), 'cover', false, 1500);
  expect(c.isDark('tools')).toBe(true);
});

it('keeps white ink on grey and moderately bright content, inverting only near white', () => {
  for (const value of [120, 180, 200, 220, 225]) {
    const c = controller();
    const sample = frame(true);
    for (let p = 0; p < sample.pixels.length; p += 4)
      sample.pixels[p] = sample.pixels[p + 1] = sample.pixels[p + 2] = value;
    c.sample(Symbol(), sample, 'cover', false, 0);
    expect(c.isDark('tools'), `display grey ${value}`).toBe(false);
  }
  const c = controller();
  c.sample(Symbol(), frame(true), 'cover', false, 0);
  expect(c.isDark('tools')).toBe(true);
});

it('tracks painted image coordinates and separate controls after crop, move and resize', () => {
  const c = controller(),
    source = Symbol();
  c.setRegion('close', { x: 1130, y: 20, width: 40, height: 40 });
  c.setPicture(source, { x: 100, y: 0, width: 1000, height: 675 });
  c.sample(source, frame(true), 'contain', false, 0);
  expect(c.isDark('tools')).toBe(true);
  expect(c.isDark('close')).toBe(false);
  c.setPicture(source, { x: 0, y: -150, width: 1200, height: 900 });
  expect(c.isDark('close')).toBe(true);
  c.setViewport({ x: 50, y: 60, width: 900, height: 800 });
  c.setRegion('close', { x: 890, y: 80, width: 40, height: 40 });
  c.setPicture(source, { x: 130, y: 60, width: 740, height: 800 });
  expect(c.isDark('close')).toBe(false);
});

it('uses nearby confidence for an ambiguous edge without overriding a dark local backdrop', () => {
  const source = Symbol(),
    c = controller();
  c.setRegion('tools', { x: 880, y: 20, width: 124, height: 40 });
  c.setRegion('settings', { x: 1040, y: 20, width: 40, height: 40 });
  c.setRegion('close', { x: 1130, y: 20, width: 40, height: 40 });
  const sample = frame(true);
  for (let y = 0; y < 72; y++)
    for (let x = 119; x < 128; x++) {
      const p = (y * 128 + x) * 4;
      sample.pixels[p] = sample.pixels[p + 1] = sample.pixels[p + 2] = 190;
    }
  c.sample(source, sample, 'cover', false, 0);
  expect(c.isDark('close')).toBe(true);
  for (let y = 0; y < 72; y++)
    for (let x = 119; x < 128; x++) {
      const p = (y * 128 + x) * 4;
      sample.pixels[p] = sample.pixels[p + 1] = sample.pixels[p + 2] = 30;
    }
  c.sample(source, sample, 'cover', false, 300);
  c.sample(source, sample, 'cover', false, 600);
  expect(c.isDark('close')).toBe(false);
  expect(c.isDark('settings')).toBe(true);
});

it('respects contain letterboxing and recomputes a paused frame after switching to Fill', () => {
  const c = controller(),
    source = Symbol();
  c.setSize({ width: 1200, height: 900 });
  c.sample(source, frame(true), 'contain', false, 0);
  expect(c.isDark('tools')).toBe(false);
  c.presentation(source, 'cover', false);
  expect(c.isDark('tools')).toBe(true);
});

it('handles BGRA, transparent pixels, source ownership and malformed input', () => {
  const c = controller(),
    source = Symbol();
  const sample = frame(true, 'bgra');
  for (let p = 0; p < sample.pixels.length; p += 4) {
    sample.pixels[p] = 0;
    sample.pixels[p + 1] = 240;
    sample.pixels[p + 2] = 255;
  }
  c.sample(source, sample, 'cover', false, 0);
  expect(c.isDark('tools')).toBe(true);
  c.sample(source, { ...sample, pixels: new Uint8Array(1) }, 'cover', false, 500);
  expect(c.isDark('tools')).toBe(true);
  c.clear(Symbol());
  expect(c.hasSample()).toBe(true);
  c.clear(source);
  expect(c.hasSample()).toBe(false);
  sample.pixels.fill(0);
  c.sample(Symbol(), sample, 'cover', false, 1000);
  expect(c.isDark('tools')).toBe(false);
});

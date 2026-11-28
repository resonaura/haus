/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_HAPTICS, parseHapticPreferences } from '../../src/contracts.js';
import { NativeHaptics } from '../../src/desktop/standard.js';
import { DesktopHaptics, openDesktopHaptics } from '../../src/desktop/service.js';
import { kernelBit, linuxEffect } from '../../src/desktop/linux.js';
import { hapticProfile } from '../../src/desktop/profile.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

afterEach(() => vi.useRealTimers());

function fixture(preferences = DEFAULT_HAPTICS) {
  let active = true,
    at = 100;
  const backend = {
    capability: 'available' as const,
    description: 'Fixture',
    claimInput: vi.fn(() => true),
    pulse: vi.fn(
      (
        _preferences: typeof DEFAULT_HAPTICS,
        _kind: import('../../src/contracts.js').HapticEffect,
      ) => true,
    ),
    close: vi.fn(),
  };
  const load = vi.fn(() => backend),
    save = vi.fn(async () => undefined);
  const port = new DesktopHaptics(
    preferences,
    save,
    () => active,
    load,
    new NativeHaptics('win32'),
    () => at,
  );
  return {
    port,
    backend,
    load,
    save,
    blur: () => {
      active = false;
    },
    advance: (ms: number) => {
      at += ms;
    },
  };
}

it('honors disabled device feedback and coalesces duplicate step sources', () => {
  const { port, load, backend, advance } = fixture({ ...DEFAULT_HAPTICS, activation: false });
  port.perform('power-on', 'pointer');
  expect(load).not.toHaveBeenCalled();
  port.perform('detent');
  port.perform('detent');
  expect(backend.pulse).toHaveBeenCalledTimes(1);
  advance(35);
  port.perform('detent');
  expect(backend.pulse).toHaveBeenCalledTimes(2);
  port.close();
  expect(backend.close).toHaveBeenCalledOnce();
});

it('defaults device feedback on, requires a verified trackpad click and distinguishes each action', () => {
  vi.useFakeTimers();
  expect(DEFAULT_HAPTICS.activation).toBe(true);
  const { port, backend, advance } = fixture();
  backend.claimInput.mockReturnValue(false);
  port.perform('power-on', 'pointer');
  vi.advanceTimersByTime(100);
  expect(backend.pulse).not.toHaveBeenCalled();
  backend.claimInput.mockReturnValue(true);
  for (const kind of ['power-on', 'power-off', 'lock', 'unlock'] as const) {
    advance(40);
    port.perform(kind, 'pointer');
    vi.advanceTimersByTime(DEFAULT_HAPTICS.delayMs);
  }
  expect(backend.pulse.mock.calls.map((call) => call[1])).toEqual([
    'power-on',
    'power-off',
    'lock',
    'unlock',
  ]);
  const patterns = ['power-on', 'power-off', 'lock', 'unlock'].map((kind) =>
    hapticProfile(DEFAULT_HAPTICS, kind as 'power-on' | 'power-off' | 'lock' | 'unlock'),
  );
  expect(new Set(patterns.map((profile) => JSON.stringify(profile))).size).toBe(4);
  expect(linuxEffect(DEFAULT_HAPTICS, true, -1, 'power-on')).not.toEqual(
    linuxEffect(DEFAULT_HAPTICS, true, -1, 'power-off'),
  );
  expect(linuxEffect(DEFAULT_HAPTICS, false, -1, 'lock')).not.toEqual(
    linuxEffect(DEFAULT_HAPTICS, false, -1, 'unlock'),
  );
  port.close();
});

it('does not open native services when disabled and rechecks unavailable hardware lazily', () => {
  const disabled = fixture({ ...DEFAULT_HAPTICS, enabled: false });
  disabled.port.probe();
  disabled.port.perform('detent');
  expect(disabled.load).not.toHaveBeenCalled();
  disabled.port.close();
  let at = 100;
  const load = vi.fn(() => ({
    capability: 'unsupported' as const,
    description: 'No device',
    claimInput: () => false,
    pulse: () => false,
    close: () => undefined,
  }));
  const port = new DesktopHaptics(
    DEFAULT_HAPTICS,
    async () => undefined,
    () => true,
    load,
    new NativeHaptics('win32'),
    () => at,
  );
  port.probe();
  port.probe();
  expect(load).toHaveBeenCalledOnce();
  at += 4999;
  port.probe();
  expect(load).toHaveBeenCalledOnce();
  at++;
  port.probe();
  expect(load).toHaveBeenCalledTimes(2);
  port.close();
});

it('delays the extra click and cancels it on loss of focus, disable or disposal', async () => {
  vi.useFakeTimers();
  const { port, backend, blur, advance } = fixture({ ...DEFAULT_HAPTICS, activation: true });
  port.perform('power-on', 'pointer');
  vi.advanceTimersByTime(17);
  expect(backend.pulse).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(backend.pulse).toHaveBeenCalledOnce();
  advance(40);
  port.perform('power-on', 'pointer');
  await port.update({ ...DEFAULT_HAPTICS, activation: true, enabled: false });
  vi.advanceTimersByTime(100);
  expect(backend.pulse).toHaveBeenCalledOnce();
  await port.update({ ...DEFAULT_HAPTICS, activation: true });
  advance(40);
  port.perform('power-on', 'pointer');
  blur();
  vi.advanceTimersByTime(100);
  expect(backend.pulse).toHaveBeenCalledOnce();
  port.close();
  advance(100);
  port.perform('detent');
  expect(backend.pulse).toHaveBeenCalledOnce();
});

it('preserves settings on save failure and exposes unavailable/denied/disconnected backends', async () => {
  const { port, save, backend } = fixture();
  save.mockRejectedValueOnce(new Error('Read only.'));
  await expect(port.update({ ...DEFAULT_HAPTICS, activation: false })).rejects.toThrow('Read only');
  expect(port.getSnapshot().preferences.activation).toBe(true);
  backend.pulse.mockReturnValue(false);
  port.perform('detent');
  expect(port.getSnapshot().capability).toBe('failed');
  expect(backend.close).toHaveBeenCalledOnce();
  const denied = new DesktopHaptics(
    DEFAULT_HAPTICS,
    async () => undefined,
    () => true,
    () => ({
      capability: 'denied',
      description: 'Access denied',
      claimInput: () => false,
      pulse: () => false,
      close: () => undefined,
    }),
  );
  denied.probe();
  expect(denied.getSnapshot().capability).toBe('denied');
  denied.close();
});

it('persists local settings and rejects untrusted bounds and malformed stored values', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'haus-haptics-'));
  try {
    const port = await openDesktopHaptics(directory, () => false);
    await port.update({ ...DEFAULT_HAPTICS, activation: false, intensity: 0.5, delayMs: 30 });
    port.close();
    const restored = await openDesktopHaptics(directory, () => false);
    expect(restored.getSnapshot().preferences).toMatchObject({
      activation: false,
      intensity: 0.5,
      delayMs: 30,
    });
    restored.close();
    expect(JSON.parse(await readFile(join(directory, 'haptics'), 'utf8'))).toMatchObject({
      activation: false,
    });
    await writeFile(join(directory, 'haptics'), '{broken');
    const invalid = await openDesktopHaptics(directory, () => false);
    expect(invalid.getSnapshot().preferences.enabled).toBe(false);
    expect(invalid.getSnapshot().capability).toBe('failed');
    expect(await readFile(join(directory, 'haptics'), 'utf8')).toBe('{broken');
    invalid.close();
    for (const patch of [
      { intensity: Infinity },
      { intensity: 1 },
      { delayMs: -1 },
      { delayMs: 61 },
      { style: 'speech' },
      { enabled: 'true' },
    ])
      expect(() => parseHapticPreferences({ ...DEFAULT_HAPTICS, ...patch })).toThrow('Invalid');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('encodes LP64 Linux FF_HAPTIC and periodic effects without changing automatic click state', () => {
  const haptic = linuxEffect(DEFAULT_HAPTICS, true);
  expect(haptic.length).toBe(48);
  expect(haptic.readInt16LE(2)).toBe(-1);
  expect(haptic.readUInt16LE(0)).toBe(0x4f);
  expect(haptic.readUInt16LE(16)).toBe(0x1003);
  expect(haptic.readUInt16LE(22)).toBe(23);
  expect(haptic.readUInt16LE(24)).toBe(0);
  const periodic = linuxEffect({ ...DEFAULT_HAPTICS, style: 'soft' }, false, 7, 'detent');
  expect(periodic.readInt16LE(2)).toBe(7);
  expect(periodic.readUInt16LE(0)).toBe(0x51);
  expect(periodic.readUInt16LE(10)).toBe(9);
  expect(periodic.readUInt16LE(16)).toBe(0x5a);
  expect(kernelBit('8000 0', 79)).toBe(true);
  expect(kernelBit('0 80', 7)).toBe(true);
  for (const invalid of ['invalid', '   ', 'ff 0z', 'fffffffffffffffff'])
    expect(kernelBit(invalid, 7)).toBe(false);
  expect(kernelBit('ff', 1.5)).toBe(false);
});

it('validates constructor bounds before opening hardware and exposes immutable preferences', () => {
  const load = vi.fn(() => {
    throw new Error('Must not load');
  });
  expect(
    () =>
      new DesktopHaptics(
        { ...DEFAULT_HAPTICS, intensity: 4 },
        async () => undefined,
        () => true,
        load,
      ),
  ).toThrow('Invalid');
  expect(load).not.toHaveBeenCalled();
  const { port } = fixture();
  expect(Object.isFrozen(port.getSnapshot())).toBe(true);
  expect(Object.isFrozen(port.getSnapshot().preferences)).toBe(true);
  port.close();
});

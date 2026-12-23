/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** What goes over the bridge to `modules/haus-surface`, and what is agreed with its two programs. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { SURFACE_LIMITS, SURFACE_SCHEMA, type SurfaceNews } from '@haus/client/surface';
import { WRIST_ICONS } from '@haus/core/wrist';
import app from '../app.json';
import { createSurfaceDevice } from '../src/platform/surface/device';

const read = (file: string) => readFileSync(resolve(import.meta.dirname, '..', file), 'utf8');
const swift = read('targets/HausWidget/News.swift');
const kotlin = read(
  'modules/haus-surface/android/src/main/java/app/haus/mobile/surface/HomeWidget.kt',
);
const news: SurfaceNews = {
  schema: SURFACE_SCHEMA,
  name: 'Home',
  at: 1,
  lightsOn: 0,
  alerts: 0,
  tiles: [
    {
      id: 'light.a',
      name: 'A',
      text: 'On',
      icon: 'light',
      on: true,
      live: true,
      link: 'haus://home',
    },
  ],
};

it('hands over text, and an empty one for no home', () => {
  const said: string[] = [];
  const device = createSurfaceDevice({
    show: (text) => void said.push(text),
    shortcuts: (text) => void said.push(text),
  });
  device.show(news);
  device.show(undefined);
  device.shortcuts([]);
  expect(JSON.parse(said[0] ?? '')).toEqual(news);
  expect(said.slice(1)).toEqual(['', '[]']);
  expect(device.notes).toBeUndefined();
});

it('has every field and every picture in the widgets of both systems', () => {
  for (const field of [...Object.keys(news), ...Object.keys(news.tiles[0] ?? {})]) {
    expect(swift).toContain(`let ${field}:`);
    if (field !== 'id') expect(kotlin).toContain(`"${field}"`);
  }
  for (const icon of WRIST_ICONS.filter((name) => name !== 'other')) {
    expect(swift).toContain(`case "${icon}":`);
    expect(kotlin).toContain(`"${icon}" -> R.drawable.haus_${icon}`);
  }
  expect(swift).toContain(`news.schema == ${SURFACE_SCHEMA}`);
  expect(kotlin).toContain(`"schema") == ${SURFACE_SCHEMA}`);
  expect(SURFACE_LIMITS.goodForMs).toBe(60 * 60_000);
  expect(swift).toContain('addingTimeInterval(60 * 60)');
  expect(kotlin).toContain('GOOD_FOR_MS = 60 * 60_000L');
});

it('shares one shelf between the app and its widget', () => {
  const [group] = app.expo.ios.entitlements['com.apple.security.application-groups'];
  expect(group).toBe('group.app.haus.mobile');
  for (const file of [
    'targets/HausWidget/News.swift',
    'targets/HausWidget/expo-target.config.js',
    'modules/haus-surface/ios/HausSurfaceModule.swift',
  ])
    expect(read(file)).toContain(group);
});

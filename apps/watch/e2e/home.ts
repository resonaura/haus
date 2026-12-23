/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

const light = (id: string, name: string, room: string, on: boolean, value: number) => ({
  id,
  name,
  room,
  icon: 'light',
  text: on ? `${value}%` : 'Off',
  on,
  live: true,
  press: { act: 'toggle', label: on ? 'Turn off' : 'Turn on', want: on ? 'off' : 'on' },
  dial: { act: 'level', label: 'Brightness', value, min: 0, max: 100, step: 5, unit: '%' },
});

/**
 * What a watch remembers of a home that it heard from so many minutes ago. With it on the watch the
 * app shows pages without a phone and without a hub, as it does out of reach of both.
 */
export const remembered = (minutes: number): string =>
  JSON.stringify({
    glance: {
      schema: 1,
      source: 'walk',
      number: 1,
      home: 'home-walk',
      name: 'Walk home',
      control: true,
      live: true,
      tiles: [
        light('lamp', 'Reading lamp', 'Library', true, 40),
        light('shelf', 'Shelf light', 'Library', false, 0),
      ],
      favorites: ['lamp'],
      scenes: [],
      rooms: [{ id: 'library', name: 'Library', tiles: ['lamp', 'shelf'] }],
      alerts: [],
      lightsOn: 1,
    },
    at: Date.now() - minutes * 60_000,
  });

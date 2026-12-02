/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  addButton,
  addRing,
  canPlace,
  createRemote,
  findSignalConflicts,
  firstFreeCell,
  getKey,
  keysForSignal,
  moveItem,
  normalizeIrCode,
  parseIrCode,
  parseIrReception,
  placementOptionsAt,
  removeItem,
  resizeGrid,
  resizeItem,
  sanitizeRemote,
  sanitizeRemotes,
  trimLayout,
  updateButtonShape,
  updateKey,
  type RemoteLayout,
} from '../../src/remote/index.js';
import { defaults, sanitizePreferences } from '../../src/preferences/index.js';

const base = (): RemoteLayout => createRemote('tv', 'TV');

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

describe('IR signals', () => {
  it('canonicalises codes and rejects malformed ones', () => {
    expect(normalizeIrCode(' NEC:0x04fb:0x8 ')).toBe('nec:0x4FB:0x8');
    expect(parseIrCode('nec:0x4:0x8')).toEqual({ protocol: 'nec', address: 4, command: 8 });
    for (const bad of [
      'nec:4:8',
      'foo:0x1:0x2',
      'nec:0x1',
      'nec:0x1:0x2:0x3',
      'nec:0x1FFFFFFFF:0x1',
      7,
    ]) {
      expect(normalizeIrCode(bad)).toBeNull();
    }
  });

  it('parses receiver sensor states and keeps repeated codes distinct by sequence', () => {
    const first = parseIrReception('{"seq":1,"code":"nec:0x4:0x8"}');
    const second = parseIrReception('{"seq":2,"code":"nec:0x4:0x8"}');
    expect(first?.code).toBe(second?.code);
    expect(first?.seq).not.toBe(second?.seq);
    for (const bad of [
      'unknown',
      '',
      '[]',
      '{"seq":-1,"code":"nec:0x1:0x2"}',
      '{"seq":1,"code":"x"}',
    ]) {
      expect(parseIrReception(bad)).toBeNull();
    }
  });
});

describe('remote grid', () => {
  it('places, rejects overlap/out-of-bounds and finds free cells', () => {
    let layout = must(addButton(base(), 'a', { col: 0, row: 0 }));
    expect(addButton(layout, 'b', { col: 0, row: 0 })).toBeNull();
    expect(addButton(layout, 'b', { col: 3, row: 0 })).toBeNull();
    layout = must(addButton(layout, 'b'));
    expect(layout.items.find((item) => item.id === 'b')).toMatchObject({ col: 1, row: 0 });
    expect(
      firstFreeCell({ ...layout, columns: 1, rows: 1 }, { colSpan: 1, rowSpan: 1 }),
    ).toBeNull();
  });

  it('reports what fits at a grid slot and why larger items do not fit', () => {
    const empty = base(); // 3x5
    expect(placementOptionsAt(empty, 0, 0)).toEqual([
      { type: 'button', size: 1, label: 'Button (1×1)', fits: true },
      { type: 'ring', size: 3, label: 'Ring pad (3×3)', fits: true },
      { type: 'ring', size: 4, label: 'Ring pad (4×4)', fits: false, reason: 'exceeds right edge' },
      { type: 'ring', size: 5, label: 'Ring pad (5×5)', fits: false, reason: 'exceeds right edge' },
    ]);

    expect(placementOptionsAt(empty, 2, 4)).toEqual([
      { type: 'button', size: 1, label: 'Button (1×1)', fits: true },
      {
        type: 'ring',
        size: 3,
        label: 'Ring pad (3×3)',
        fits: false,
        reason: 'exceeds right & bottom edges',
      },
      {
        type: 'ring',
        size: 4,
        label: 'Ring pad (4×4)',
        fits: false,
        reason: 'exceeds right & bottom edges',
      },
      {
        type: 'ring',
        size: 5,
        label: 'Ring pad (5×5)',
        fits: false,
        reason: 'exceeds right & bottom edges',
      },
    ]);

    const blocked = must(addButton(empty, 'mid', { col: 1, row: 1 }));
    expect(placementOptionsAt(blocked, 0, 0)[1]).toEqual({
      type: 'ring',
      size: 3,
      label: 'Ring pad (3×3)',
      fits: false,
      reason: 'overlaps existing key',
    });
  });

  it('adds a ring that blocks its whole footprint and keeps five independent keys', () => {
    const layout = must(addRing(base(), 'ring'));
    expect(addButton(layout, 'x', { col: 1, row: 1 })).toBeNull();
    const next = updateKey(
      layout,
      { itemId: 'ring', direction: 'up' },
      { label: 'Up', tone: 'success' },
    );
    expect(getKey(next, { itemId: 'ring', direction: 'up' })).toMatchObject({
      label: 'Up',
      tone: 'success',
    });
    expect(getKey(next, { itemId: 'ring', direction: 'down' })?.tone).toBe('default');
    expect(getKey(next, { itemId: 'ring' })).toBeUndefined();
  });

  it('moves and resizes only into free space', () => {
    let layout = must(addButton(base(), 'a', { col: 0, row: 0 }));
    layout = must(addButton(layout, 'b', { col: 2, row: 0 }));
    expect(moveItem(layout, 'a', 2, 0)).toBeNull();
    expect(moveItem(layout, 'a', 1, 3)).not.toBeNull();
    expect(resizeItem(layout, 'a', { colSpan: 3, rowSpan: 1 })).toBeNull();
    expect(resizeItem(layout, 'a', { colSpan: 2, rowSpan: 2 })).not.toBeNull();
    expect(canPlace(layout, { ...layout.items[0]!, col: -1 })).toBe(false);
  });

  it('refuses to shrink the grid over existing items', () => {
    const layout = must(addButton(base(), 'a', { col: 2, row: 4 }));
    expect(resizeGrid(layout, 2, 5)).toBeNull();
    expect(resizeGrid(layout, 3, 5)).not.toBeNull();
    expect(removeItem(layout, 'a').items).toHaveLength(0);
  });

  it('trims to content so a lone button is a 1×1 centred layout', () => {
    const layout = must(addButton(base(), 'solo', { col: 2, row: 3 }));
    const trimmed = trimLayout(layout);
    expect(trimmed).toMatchObject({ columns: 1, rows: 1 });
    expect(trimmed.items[0]).toMatchObject({ col: 0, row: 0 });
    expect(trimLayout(base())).toMatchObject({ columns: 1, rows: 1, items: [] });
  });

  it('matches several keys to one received signal', () => {
    let layout = must(addButton(base(), 'a', { col: 0, row: 0 }));
    layout = must(addRing(layout, 'ring', 3, { col: 0, row: 1 }));
    layout = updateKey(layout, { itemId: 'a' }, { signals: ['nec:0x4:0x8'] });
    layout = updateKey(
      layout,
      { itemId: 'ring', direction: 'center' },
      { signals: ['nec:0x4:0x8', 'nec:0x4:0x9'] },
    );
    expect(keysForSignal(layout, 'nec:0x4:0x8').map((entry) => entry.ref)).toEqual([
      { itemId: 'a' },
      { itemId: 'ring', direction: 'center' },
    ]);
  });
});

describe('signal conflicts', () => {
  const remote = (id: string, name: string, signals: string[]): RemoteLayout =>
    updateKey(
      must(addButton(createRemote(id, name), 'k', { col: 0, row: 0 })),
      { itemId: 'k' },
      { signals, label: 'Power' },
    );

  it('lists other keys that already use a learned code, across and within remotes', () => {
    const tv = remote('tv', 'TV', ['nec:0x4:0x8', 'nec:0x4:0x9']);
    const bar = remote('bar', 'Soundbar', ['nec:0x4:0x9']);
    const conflicts = findSignalConflicts(
      [tv, bar],
      { remoteId: 'tv', ref: { itemId: 'k' } },
      tv.items[0] && ['nec:0x4:0x8', 'nec:0x4:0x9'],
    );
    expect(conflicts).toEqual([
      {
        remoteId: 'bar',
        remoteName: 'Soundbar',
        ref: { itemId: 'k' },
        label: 'Power',
        code: 'nec:0x4:0x9',
        sameRemote: false,
      },
    ]);
    expect(
      findSignalConflicts([tv], { remoteId: 'tv', ref: { itemId: 'k' } }, ['nec:0x4:0x8']),
    ).toEqual([]);
  });
});

describe('remote sanitation', () => {
  it('round-trips a valid layout and normalises keys', () => {
    let layout = must(addButton(base(), 'a', { col: 0, row: 0 }));
    layout = updateKey(
      layout,
      { itemId: 'a' },
      {
        label: 'Power',
        icon: 'power',
        tone: 'danger',
        signals: ['NEC:0x4:0x8', 'nec:0x4:0x8', 'nec:0x4:0x9'],
        binding: { kind: 'scene', entityId: 'scene.movie' },
      },
    );
    layout = updateButtonShape(layout, 'a', 'square');
    const clean = must(sanitizeRemote(JSON.parse(JSON.stringify(layout))));
    expect(clean.items[0]).toMatchObject({ type: 'button', shape: 'square' });
    expect(updateButtonShape(clean, 'a', 'circle').items[0]).not.toHaveProperty('shape');
    expect(getKey(clean, { itemId: 'a' })).toEqual({
      label: 'Power',
      icon: 'power',
      tone: 'danger',
      signals: ['nec:0x4:0x8', 'nec:0x4:0x9'],
      binding: { kind: 'scene', entityId: 'scene.movie' },
    });
  });

  it('upgrades the former single signal field and caps the number of codes', () => {
    const many = Array.from({ length: 12 }, (_, index) => `nec:0x4:0x${index + 1}`);
    const clean = must(
      sanitizeRemote({
        id: 'tv',
        columns: 1,
        rows: 1,
        items: [
          {
            type: 'button',
            id: 'a',
            col: 0,
            row: 0,
            colSpan: 1,
            rowSpan: 1,
            key: { signal: 'nec:0x4:0x8' },
          },
          {
            type: 'button',
            id: 'b',
            col: 0,
            row: 0,
            colSpan: 1,
            rowSpan: 1,
            key: { signals: many },
          },
        ],
      }),
    );
    expect(getKey(clean, { itemId: 'a' })?.signals).toEqual(['nec:0x4:0x8']);
  });

  it('drops hostile or inconsistent data', () => {
    const dirty = {
      id: 'tv',
      name: '  ',
      columns: 3,
      rows: 3,
      items: [
        {
          type: 'button',
          id: 'ok',
          col: 0,
          row: 0,
          colSpan: 1,
          rowSpan: 1,
          key: {
            tone: 'weird',
            icon: 'Bad Icon!',
            signal: 'zzz',
            binding: { kind: 'scene', entityId: 'automation.x' },
          },
        },
        { type: 'button', id: 'ok', col: 1, row: 0, colSpan: 1, rowSpan: 1 },
        { type: 'button', id: 'clash', col: 0, row: 0, colSpan: 1, rowSpan: 1 },
        { type: 'button', id: 'outside', col: 3, row: 0, colSpan: 1, rowSpan: 1 },
        { type: 'ring', id: 'ring', col: 0, row: 1, size: 9 },
        { type: 'ring', id: 'ring2', col: 0, row: 0, size: 3 },
        'junk',
      ],
    };
    const clean = must(sanitizeRemote(dirty));
    expect(clean.name).toBe('Remote');
    expect(clean.items.map((item) => item.id)).toEqual(['ok']);
    expect(getKey(clean, { itemId: 'ok' })).toEqual({ tone: 'default' });
    expect(sanitizeRemote({ id: '../x', columns: 2, rows: 2 })).toBeNull();
    expect(sanitizeRemote({ id: 'x', columns: 99, rows: 2 })).toBeNull();
    expect(sanitizeRemotes({ a: { id: 'b', columns: 1, rows: 1 }, __proto__: null })).toEqual({});
  });

  it('is part of shared preferences with an empty default', () => {
    expect(defaults.remotes).toEqual({});
    expect(sanitizePreferences({ remotes: { tv: base(), bad: 1 } }).remotes).toEqual({
      tv: base(),
    });
  });
});

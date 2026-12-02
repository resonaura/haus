/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  addButton,
  addRing,
  createRemote,
  updateButtonShape,
  updateKey,
  type RemotesPort,
} from '@haus/core/remote';
import {
  RemoteCanvas,
  RemoteEditor,
  RemotesWorkspace,
  remoteTonePalette,
} from '../src/components/remotes/index.js';
import { lucideKebab } from '../src/components/remotes/lucide.js';
import { HausUiProvider } from '../src/primitives/index.js';

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected value');
  return value;
}

describe('shared @haus/ui Remotes', () => {
  const layout = (() => {
    let r = createRemote('tv', 'Living Room TV');
    r = must(addRing(r, 'dpad', 3, { col: 0, row: 0 }));
    r = updateKey(r, { itemId: 'dpad', direction: 'up' }, { label: 'Up', tone: 'warning' });
    r = updateKey(
      r,
      { itemId: 'dpad', direction: 'center' },
      { label: 'OK', tone: 'success', binding: { kind: 'scene', entityId: 'scene.movie' } },
    );
    r = must(addButton(r, 'pwr', { col: 1, row: 4 }));
    r = updateKey(
      r,
      { itemId: 'pwr' },
      { label: 'Power', icon: 'power', tone: 'danger', signals: ['nec:0x4:0x8', 'nec:0x4:0xFF'] },
    );
    return r;
  })();

  const port: RemotesPort = {
    remotes: [layout],
    devices: [{ id: 'd1', name: 'foxyir', online: true, canTransmit: true }],
    targets: [
      { kind: 'scene', entityId: 'scene.movie', label: 'Movie time', detail: 'scene.movie' },
      {
        kind: 'automation',
        entityId: 'automation.bed',
        label: 'Bedtime',
        detail: 'automation.bed',
      },
    ],
    receptions: {},
    canEdit: true,
    onSave() {},
    onDelete() {},
    async onRun() {},
    async onTransmit() {},
    async onRunBinding() {},
  };

  it('converts Lucide PascalCase names to kebab-case cleanly', () => {
    expect(lucideKebab('Volume2')).toBe('volume-2');
    expect(lucideKebab('ArrowUpDown')).toBe('arrow-up-down');
    expect(lucideKebab('Gamepad2')).toBe('gamepad-2');
  });

  it('maps button tones to shared semantic theme tokens', () => {
    expect(remoteTonePalette('danger').foreground).toEqual({ kind: 'token', name: 'critical' });
    expect(remoteTonePalette('warning').foreground).toEqual({ kind: 'token', name: 'warning' });
    expect(remoteTonePalette('success').foreground).toEqual({ kind: 'token', name: 'success' });
    expect(remoteTonePalette('default').foreground).toEqual({ kind: 'token', name: 'textPrimary' });
  });

  it('keeps unoccupied grid space in view mode while showing empty slots in edit mode', () => {
    let solo = updateKey(
      must(addButton(createRemote('solo', 'Solo'), 'b1', { col: 2, row: 4 })),
      { itemId: 'b1' },
      { label: 'Go', icon: 'sparkles', tone: 'success' },
    );
    solo = updateButtonShape(solo, 'b1', 'square');

    const viewHtml = renderToStaticMarkup(
      createElement(
        HausUiProvider,
        { mode: 'dark' },
        createElement(RemoteCanvas, {
          layout: solo,
          mode: 'view',
          cell: 72,
          gap: 12,
          onKey() {},
        }),
      ),
    );
    expect(viewHtml).toContain('width:240px;height:408px');
    expect(viewHtml).toContain('superellipse(1.4)');
    expect(viewHtml).toContain('Go');
    expect(viewHtml).not.toContain('remote-slot-');

    const editHtml = renderToStaticMarkup(
      createElement(
        HausUiProvider,
        { mode: 'dark' },
        createElement(RemoteCanvas, {
          layout: solo,
          mode: 'edit',
          cell: 56,
          gap: 8,
          onKey() {},
        }),
      ),
    );
    expect(editHtml).toContain('remote-slot-0-0');
    expect(editHtml).toContain('remote-slot-2-3');
    expect(editHtml).not.toContain('remote-slot-2-4');
  });

  it('renders ring controls, customized buttons, and editor tools across shared primitives', () => {
    const workspaceHtml = renderToStaticMarkup(
      createElement(HausUiProvider, { mode: 'dark' }, createElement(RemotesWorkspace, { port })),
    );
    expect(workspaceHtml).toContain('Living Room TV');
    expect(workspaceHtml).toContain('1 IR receiver online');
    expect(workspaceHtml).toContain('data-haus-kind="remote-ring"');
    expect(workspaceHtml).toContain('Power');
    expect(workspaceHtml).toContain('OK');

    const editorHtml = renderToStaticMarkup(
      createElement(
        HausUiProvider,
        { mode: 'dark' },
        createElement(RemoteEditor, { remote: layout, isNew: false, port, onClose() {} }),
      ),
    );
    expect(workspaceHtml).toContain('Physical: Off');
    expect(editorHtml).toContain('Tap any + cell to add a button or ring');
    expect(editorHtml).not.toContain('Select / move');
    expect(editorHtml).toContain('Run keys from the physical remote');
  });
});

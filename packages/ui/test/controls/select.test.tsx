/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import {
  HausUiProvider,
  Select,
  SelectInput,
  SelectBlueprint,
  renderUiNodeThroughHost,
  useHausUi,
} from '../../src/index.js';

const items = [
  { value: 'auto', label: 'Automatic' },
  { value: 'miku', label: 'Miku' },
  { value: 'offline', label: 'Unavailable', disabled: true },
];

it('renders legacy platform and blueprint consumers through the kit combobox', () => {
  function Blueprint() {
    const ctx = useHausUi();
    return renderUiNodeThroughHost(
      new SelectBlueprint().build(
        {
          id: 'blueprint',
          value: 'auto',
          options: items,
        },
        ctx.theme,
      ),
      ctx,
    );
  }
  const html = renderToStaticMarkup(
    <HausUiProvider>
      <SelectInput id="legacy" value="miku" options={items} ariaLabel="Legacy picker" />
      <Blueprint />
    </HausUiProvider>,
  );
  expect(html.match(/role="combobox"/g)).toHaveLength(2);
  expect(html.match(/data-haus-kind="select-field"/g)).toHaveLength(2);
  expect(html).toContain('aria-label="Legacy picker"');
  expect(html).toContain('id="blueprint"');
  for (const select of html.matchAll(/<select\b[^>]*>/g)) {
    expect(select[0]).toContain('aria-hidden="true"');
    expect(select[0]).toContain('tabindex="-1"');
  }
});

it('retains named multiple form values, empty required state and invalid/disabled semantics', () => {
  const html = renderToStaticMarkup(
    <HausUiProvider>
      <Select id="many" name="processors" multiple values={['auto', 'miku']} items={items} open />
      <Select id="empty" name="required" multiple values={[]} items={items} required aria-invalid />
      <Select id="disabled" name="disabled" items={items} value="miku" disabled />
    </HausUiProvider>,
  );
  expect(html).toContain('Automatic, Miku');
  expect(html).toContain('aria-multiselectable="true"');
  expect(html).toMatch(/id="many-form"[^>]*name="processors"[^>]*multiple=""/);
  expect(html).toMatch(/id="empty"[^>]*aria-required="true"[^>]*aria-invalid="true"/);
  expect(html).toMatch(/id="disabled-form"[^>]*disabled=""/);
});

it('prevents application dropdowns from bypassing kit Select', () => {
  const root = resolve(import.meta.dirname, '../../../..');
  const paths = ['packages/ui/src/components', 'apps/desktop/src', 'apps/mobile/src'];
  const violations: string[] = [];
  for (const path of paths) {
    const directory = resolve(root, path);
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
      const file = resolve(entry.parentPath, entry.name);
      const source = readFileSync(file, 'utf8');
      if (/\bSelectInput\b|@gpuix\/react\/select|<select\b/.test(source)) violations.push(file);
    }
  }
  expect(violations).toEqual([]);
});

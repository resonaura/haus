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
import { GPUIX_CONTENT_HOST } from '../../src/gpui/index.js';
import { createHausUiTheme } from '../../src/generated/index.js';
import { createDefaultShaderRegistry } from '../../src/ir/materials.js';
import { DOM_HOST_ADAPTER } from '../../src/renderers/dom-host.js';
import { NativeSceneGraphRenderer } from '../../src/renderers/native-ir.js';
import { ReactDomRenderer } from '../../src/renderers/react-dom.js';
import { ReactNativeRenderer } from '../../src/renderers/react-native.js';
import { Theme } from '../../src/ir/theme.js';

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

it('truncates long Select trigger labels with single-line ellipsis in DOM and GPUIX', () => {
  const longLabel = 'NVR automatically · follow Live priorities across all rooms';
  const html = renderToStaticMarkup(
    <HausUiProvider>
      <Select id="long-select" value="auto" items={[{ value: 'auto', label: longLabel }]} />
    </HausUiProvider>,
  );
  expect(html).toContain(`title="${longLabel}"`);
  expect(html).toMatch(
    /<button\b(?=[^>]* id="long-select")[^>]*>.*?<span\b(?=[^>]*white-space:nowrap)(?=[^>]*overflow:hidden)(?=[^>]*text-overflow:ellipsis)[^>]*>NVR automatically · follow Live priorities across all rooms<\/span>/,
  );
  expect(html).toMatch(/data-haus-kind="popover-anchor"[^>]*min-width:0px;max-width:100%/);

  const theme = createHausUiTheme('dark');
  const element = GPUIX_CONTENT_HOST.renderText(
    {
      children: longLabel,
      style: { typography: { truncate: true, maxLines: 1, whiteSpace: 'nowrap' } },
    },
    {
      theme,
      viewport: {
        width: 1280,
        height: 800,
        dpr: 2,
        reducedMotion: false,
        reducedTransparency: false,
        highContrast: false,
      },
      shaders: createDefaultShaderRegistry(),
      themeDefinition: Theme.dark,
      globalTheme: theme,
      globalThemeDefinition: Theme.dark,
      host: DOM_HOST_ADAPTER,
      contentHost: GPUIX_CONTENT_HOST,
      domRenderer: new ReactDomRenderer(),
      nativeRenderer: new NativeSceneGraphRenderer(),
      reactNativeRenderer: new ReactNativeRenderer(),
      compileToNativeIR: () => {
        throw new Error('unused');
      },
      compileToReactNative: () => {
        throw new Error('unused');
      },
    },
  ) as React.ReactElement<{ readonly style?: Record<string, unknown> }>;

  expect(element.props.style).toMatchObject({
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    lineClamp: 1,
  });
});

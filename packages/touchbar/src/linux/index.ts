/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import type * as React from 'react';
import type { TouchBarSnapshot } from '../index.js';
import { connectTouchBar } from '../desktop/client.js';
import { touchBarSocketPath } from '../desktop/path.js';

interface DrmDisplay {
  readonly width: number;
  readonly height: number;
}
interface DrmRuntime {
  readonly Box: React.ElementType;
  readonly Button: React.ElementType;
  readonly Text: React.ElementType;
  createDisplay(): DrmDisplay;
  render(
    element: React.ReactElement,
    display: DrmDisplay,
    options: Record<string, number | boolean>,
  ): { unmount(): void };
}
export interface TouchBarPanelProps {
  readonly fallback?: React.ReactNode;
}

/** Run against an installed/built react-drm checkout, using its own React version and native ABI. */
export function loadTouchBarRuntime(directory: string): { react: typeof React; drm: DrmRuntime } {
  const require = createRequire(join(resolve(directory), 'package.json'));
  const react: unknown = require('react'),
    drm: unknown = require('react-drm');
  if (
    !react ||
    typeof react !== 'object' ||
    !('createElement' in react) ||
    typeof react.createElement !== 'function' ||
    !('useState' in react) ||
    typeof react.useState !== 'function' ||
    !('useEffect' in react) ||
    typeof react.useEffect !== 'function'
  )
    throw new Error('Invalid renderer React runtime.');
  if (
    !drm ||
    typeof drm !== 'object' ||
    !('render' in drm) ||
    typeof drm.render !== 'function' ||
    !('createDisplay' in drm) ||
    typeof drm.createDisplay !== 'function' ||
    !('Box' in drm) ||
    !('Button' in drm) ||
    !('Text' in drm)
  )
    throw new Error('The built react-drm renderer is required.');
  // Public APIs verified against react-drm b9b1cae3f039dc1d64afefdc1a40955815902526.
  return { react: react as typeof React, drm: drm as DrmRuntime };
}

export function createTouchBarPanel(
  react: typeof React,
  drm: Pick<DrmRuntime, 'Box' | 'Button' | 'Text'>,
  path = touchBarSocketPath(),
): React.FunctionComponent<TouchBarPanelProps> {
  return function HausTouchBar({ fallback }: TouchBarPanelProps) {
    const [model, setModel] = react.useState<TouchBarSnapshot | null>(null);
    const connection = react.useRef<ReturnType<typeof connectTouchBar> | null>(null);
    react.useEffect(() => {
      const client = connectTouchBar(path, setModel);
      connection.current = client;
      return () => {
        connection.current = null;
        client.close();
      };
    }, []);
    if (!model?.items.length && fallback !== undefined)
      return react.createElement(react.Fragment, null, fallback);
    const text = (label: string) =>
      react.createElement(drm.Text, { fontSize: 17, color: '#ffffff' }, label);
    return react.createElement(
      drm.Box,
      {
        style: {
          flexDirection: 'row',
          alignItems: 'center',
          height: '100%',
          padding: 6,
          gap: 8,
          backgroundColor: '#000000',
        },
      },
      ...(model?.items.length
        ? model.items.map((item) =>
            react.createElement(
              drm.Button,
              {
                key: item.id,
                style: {
                  height: '100%',
                  flexGrow: 1,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 9,
                  backgroundColor: item.disabled
                    ? '#151515'
                    : item.selected
                      ? '#315e83'
                      : '#303030',
                },
                onClick: () => {
                  if (!item.disabled) connection.current?.perform(item.id, model.revision);
                },
              },
              text(item.label),
            ),
          )
        : [text('Switch to Haus for home controls')]),
    );
  };
}

export function runTouchBar(directory: string) {
  if (process.platform !== 'linux') throw new Error('The DRM Touch Bar companion runs on Linux.');
  const { react, drm } = loadTouchBarRuntime(directory),
    display = drm.createDisplay();
  const Panel = createTouchBarPanel(react, drm);
  const view = drm.render(react.createElement(Panel), display, {
    touchEnabled: true,
    flushFps: 30,
    dimSecs: 30,
    offSecs: 90,
    pixelShiftSecs: 300,
  });
  process.once('SIGINT', () => {
    view.unmount();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    view.unmount();
    process.exit(0);
  });
  return view;
}

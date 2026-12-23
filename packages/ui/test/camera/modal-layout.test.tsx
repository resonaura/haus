/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { KgxUiProvider } from '@kgx/ui';
import { CameraModalView, CameraViewMode } from '../../src/components/index.js';

const nothing = () => undefined;

/** How far from the top the picker, the date and the tools are. */
function rows(width: number): number[] {
  const html = renderToStaticMarkup(
    <KgxUiProvider mode="dark" viewportWidth={width} viewportHeight={844}>
      <CameraModalView
        title="Patio"
        view={CameraViewMode.Live}
        hasSelection={false}
        calendar={<div id="date" />}
        fill
        hasPtz={false}
        ptzOpen={false}
        settingsOpen={false}
        viewport={null}
        overlayTimeline={null}
        eventsSheet={null}
        settingsPanel={null}
        onSelectView={nothing}
        onTogglePtz={nothing}
        onToggleFill={nothing}
        onToggleSettings={nothing}
        onDismissDrawers={nothing}
        onClose={nothing}
      />
    </KgxUiProvider>,
  );
  return [...html.matchAll(/position:absolute;[^"]*?(?<![-a-z])top:(\d+)px/g)]
    .map(([, top]) => Number(top))
    .filter((top) => top > 0);
}

describe('the controls at the top of a camera', () => {
  it('are in one row when they fit next to each other', () => {
    expect(rows(1200)).toEqual([20, 20, 20]);
  });

  it('leave the first row to the tools on a tablet', () => {
    expect(rows(820)).toEqual([78, 78, 20]);
  });

  it('have a row each on a phone', () => {
    expect(rows(390)).toEqual([78, 136, 20]);
  });
});

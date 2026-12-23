/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { KgxUiProvider } from '@kgx/ui';
import { HomeOnboardingFlow } from '../../src/components/index.js';

const topPadding = (safeTop: number, own?: number) => {
  const html = renderToStaticMarkup(
    <KgxUiProvider adaptive={{ safeArea: { top: safeTop, right: 0, bottom: 0, left: 0 } }}>
      <HomeOnboardingFlow {...(own === undefined ? {} : { safeArea: { top: own } })} />
    </KgxUiProvider>,
  );
  const bar = /<[^>]*id="onboarding-topbar"[^>]*>/.exec(html)?.[0] ?? '';
  return /padding(?:-top)?:\s*(\d+)px/.exec(bar)?.[1];
};

it('keeps the bar of the welcome screen below the status bar of a phone', () => {
  expect(topPadding(0)).toBe('8');
  expect(topPadding(24)).toBe('32');
});

it('takes the insets of the window where the app names them', () => {
  expect(topPadding(24, 10)).toBe('18');
});

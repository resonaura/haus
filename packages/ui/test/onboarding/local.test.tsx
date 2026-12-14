/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { KgxUiProvider } from '@kgx/ui';
import { DirectPanel } from '../../src/components/onboarding/direct.js';
import { UpdatesPanelView } from '../../src/components/management/system-panels.js';

it('renders explicit local HTTP disclosure and verification results in the shared controls', () => {
  const html = renderToStaticMarkup(
    <KgxUiProvider mode="dark">
      <DirectPanel port={{ request: fetch }} onBack={() => undefined} />
      <UpdatesPanelView
        updates={{
          checkedAt: '2026-12-13',
          total: 1,
          availableCount: 1,
          items: [
            {
              id: 'nano:demo',
              title: 'Test Nano',
              domain: 'haus-nano',
              category: 'firmware',
              installedVersion: '1',
              latestVersion: '2',
              canInstall: false,
              updateAvailable: true,
              updatePhase: 'rollback',
              updateStatus: 'running',
              release: {
                board: 'p4-c5',
                domain: 'dev',
                channel: 'dev',
                simulated: true,
                sequence: 2,
                keyGeneration: 1,
                commit: 'b'.repeat(40),
                buildId: 'dev-unit',
                verified: false,
                bytes: 1024,
                parts: [{ hardware: 'esp32c5', abi: 1, sha256: 'a'.repeat(64) }],
              },
            },
          ],
        }}
        checking={false}
        installingId={null}
        onInstall={() => undefined}
        onBack={() => undefined}
        onCheck={() => undefined}
      />
    </KgxUiProvider>,
  );
  for (const text of [
    'unencrypted HTTP',
    'Light IP address',
    'Simulation',
    'dev-unit',
    'esp32c5',
    'ABI 1',
    'Verification required',
    'rollback',
  ])
    expect(html).toContain(text);
  expect(html).not.toContain('Signatures and hashes verified');
});

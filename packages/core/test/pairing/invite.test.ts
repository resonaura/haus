/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { expect, it } from 'vitest';
import { formatInvitation, parseInvitation } from '../../src/pairing/index.js';

const INVITATION = {
  hubUrl: 'http://192.168.1.20:8080',
  homeId: 'home-1',
  sessionId: 'pair-sess-1-2',
  code: 'ABCD1234',
};

it('comes back from its link, as a camera and as the system give it', () => {
  const link = formatInvitation(INVITATION);
  expect(parseInvitation(link)).toEqual(INVITATION);
  expect(parseInvitation(link.replace('haus://', '/'))).toEqual(INVITATION);
});

it('takes no address that carries more than an address, and no broken link', () => {
  const link = (hub: string, more: Record<string, string> = {}) =>
    `haus://join?${new URLSearchParams({ hub, home: 'h', session: 's', code: 'ABCD', ...more })}`;
  expect(parseInvitation(link('http://hub'))).toBeDefined();
  for (const hub of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'http://name:word@hub',
    'http://hub/page',
    'http://hub?x=1',
    '',
  ])
    expect(parseInvitation(link(hub))).toBeUndefined();
  expect(parseInvitation(link('http://hub', { code: '<b>' }))).toBeUndefined();
  expect(parseInvitation(link('http://hub', { session: '../x' }))).toBeUndefined();
  expect(parseInvitation('https://join?hub=http://hub')).toBeUndefined();
  expect(parseInvitation(link('http://hub', { home: 'x'.repeat(2_000) }))).toBeUndefined();
});

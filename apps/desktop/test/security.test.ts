/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { describeHubSecurity, isLoopbackHttpUrl, resolveHubSecurityState } from '@haus/core/hub';
import { expect, it } from 'vitest';

const hybrid = {
  version: 1 as const,
  protocol: 'TLSv1.3',
  keyEstablishment: 'hybrid' as const,
  negotiatedGroup: 'X25519MLKEM768',
  negotiatedGroupEvidence: 'observed' as const,
  certificateAuthenticated: true,
  authentication: 'classical-certificate' as const,
  resumed: false,
  peerFingerprint256: 'AA:'.repeat(31) + 'AA',
};

it('labels a connection hybrid only when a fresh authenticated handshake proves it', () => {
  expect(resolveHubSecurityState(true, true, hybrid)).toBe('hybrid-verified');
  expect(resolveHubSecurityState(true, true, { ...hybrid, resumed: true })).toBe('unknown');
  expect(resolveHubSecurityState(true, true, { ...hybrid, certificateAuthenticated: false })).toBe(
    'unknown',
  );
  expect(
    resolveHubSecurityState(true, true, { ...hybrid, negotiatedGroupEvidence: undefined }),
  ).toBe('unknown');
});

it('discloses when the provider constrained rather than reported the hybrid group', () => {
  expect(
    describeHubSecurity({
      securityState: 'hybrid-verified',
      security: { ...hybrid, negotiatedGroupEvidence: 'constrained' },
    }),
  ).toEqual({
    title: 'Encrypted · hybrid key establishment',
    detail:
      'TLSv1.3 · X25519MLKEM768 (constrained by this client) · classical certificate authentication',
  });
});

it('recognizes only explicit loopback HTTP origins for restricted compatibility', () => {
  expect(isLoopbackHttpUrl('http://127.0.0.1:8123')).toBe(true);
  expect(isLoopbackHttpUrl('http://[::1]:8123')).toBe(true);
  expect(isLoopbackHttpUrl('http://hub.local:8123')).toBe(false);
  expect(isLoopbackHttpUrl('https://localhost:8123')).toBe(false);
});

it('shows deferred legacy transport without claiming encryption', () => {
  expect(
    describeHubSecurity({ securityState: 'legacy-restricted', securityMigration: 'deferred' }),
  ).toEqual({
    title: 'Restricted legacy transport',
    detail:
      'Hybrid upgrade deferred; the saved session remains on this device and no token was sent over remote HTTP.',
  });
});

it('distinguishes hybrid establishment from classical certificate authentication', () => {
  expect(describeHubSecurity({ securityState: 'hybrid-verified', security: hybrid })).toEqual({
    title: 'Encrypted · hybrid key establishment',
    detail: 'TLSv1.3 · X25519MLKEM768 · classical certificate authentication',
  });
});

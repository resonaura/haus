/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

const MESSAGES: Readonly<Record<string, string>> = {
  too_many_homes: 'This device already has eight homes. Leave one of them first.',
  offline: 'The Hub cannot be reached. Check that this device is on your home network.',
  session_changed: 'This session was replaced. Open the home again.',
  insufficient_role: 'Your account cannot do that in this home.',
  capability_unsupported: 'This Hub cannot do that.',
  config_revision_conflict: 'Someone else changed this at the same time. Look again and retry.',
  embedded_pin_required:
    'Scan the code on the Hub, or enter its full address with the fingerprint.',
  embedded_pin_mismatch: 'This is not the Hub that was paired before. Nothing was sent to it.',
  embedded_pin_unavailable: 'This build cannot verify a Hub of this kind.',
  hub_security_downgrade_rejected: 'The Hub offered a weaker connection than before. Stopped.',
  'auth-required': 'Sign in to Home Assistant again.',
};

/** What a person can read. Addresses, tokens and codes stay out of it. */
export function describeError(
  error: unknown,
  fallback = 'Something went wrong. Try again.',
): string {
  if (!(error instanceof Error)) return fallback;
  const known = MESSAGES[error.message];
  if (known) return known;
  const status: unknown = Reflect.get(error, 'status');
  if (status === 403) return MESSAGES.insufficient_role!;
  if (error instanceof TypeError || /network request failed/i.test(error.message))
    return MESSAGES.offline!;
  // Sentences are written for people; codes and transport details are not.
  return /^[A-Z][^{}<>]{8,200}[.!?]$/.test(error.message) ? error.message : fallback;
}

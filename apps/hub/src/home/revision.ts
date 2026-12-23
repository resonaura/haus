/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { canonicalConfigJson } from '@haus/core/transport';

/**
 * Names the content of a rule. A client sends the revision that it read back with its change, so
 * that a change made meanwhile by somebody else is not lost. It follows from the content alone:
 * nothing is stored, and a rule that was put back as it was has its old revision again.
 */
export function ruleRevision(rule: object): string {
  return createHash('sha256').update(canonicalConfigJson(rule)).digest('hex').slice(0, 32);
}

export type Revised<T extends object> = T & { readonly revision: string };

export const withRevision = <T extends object>(rule: T): Revised<T> => ({
  ...rule,
  revision: ruleRevision(rule),
});

/**
 * Refuses a change to a rule that is no longer what the client read, or that is gone. A client that
 * sends no revision is an older one, and is served as before.
 */
export function requireRevision(current: object | undefined, expected: string | undefined): void {
  if (expected === undefined) return;
  if (current && ruleRevision(current) === expected) return;
  throw new ConflictException({
    error: 'config_revision_conflict',
    current: current ? withRevision(current) : null,
  });
}

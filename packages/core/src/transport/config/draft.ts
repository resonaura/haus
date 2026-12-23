/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  deleteEditableConfig,
  readEditableDraft,
  saveEditableConfig,
  type EditableConfig,
  type EditableKind,
  type ManagementPort,
} from '../config-editor.js';
import { isConfigConflict, reviewConfig, type ConfigReview } from './review.js';

export interface ConfigDraft {
  readonly config: EditableConfig;
  /** What the hub had when the draft was opened. Nothing for one that is new. */
  readonly opened?: EditableConfig;
  readonly baseRevision?: string;
}

/** What the hub has now, next to the draft that it refused. */
export interface ConfigConflict {
  readonly kind: 'changed';
  readonly now: EditableConfig;
  readonly baseRevision?: string;
  readonly review: ConfigReview;
}

export type ConfigOutcome =
  | { readonly kind: 'done' }
  | ConfigConflict
  /** Somebody removed it. Saving it under its old name would bring it back behind their back. */
  | { readonly kind: 'gone' };

const ATTEMPTS = 3;
const missing = (reason: unknown): boolean =>
  reason instanceof Error &&
  (Reflect.get(reason, 'status') === 404 || /not found|not_found|\b404\b/i.test(reason.message));

async function change(
  port: ManagementPort,
  kind: EditableKind,
  id: string,
  draft: ConfigDraft,
  write: (baseRevision?: string) => Promise<void>,
): Promise<ConfigOutcome> {
  const { opened } = draft;
  let { baseRevision } = draft;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await write(baseRevision);
      return { kind: 'done' };
    } catch (reason) {
      const refused = isConfigConflict(reason);
      if (!opened || !(refused || missing(reason))) throw reason;
      const read = await readEditableDraft(port, kind, id).catch((error: unknown) => {
        if (missing(error)) return undefined;
        throw error;
      });
      if (!read) return { kind: 'gone' };
      if (!refused) throw reason;
      const review = reviewConfig(kind, opened, draft.config, read.config);
      if (review.theirs.length > 0)
        return { kind: 'changed', now: read.config, baseRevision: read.baseRevision, review };
      // A hub with one revision for everything refuses for a change somewhere else as well.
      if (attempt === ATTEMPTS || read.baseRevision === baseRevision) throw reason;
      ({ baseRevision } = read);
    }
  }
}

/** Saves a draft. Nothing is written over a change by somebody else without being asked to. */
export function saveDraft(
  port: ManagementPort,
  kind: EditableKind,
  id: string,
  draft: ConfigDraft,
): Promise<ConfigOutcome> {
  return change(port, kind, id, draft, (baseRevision) =>
    saveEditableConfig(port, kind, id, draft.config, draft.opened, baseRevision),
  );
}

/** Removes what was opened. If it is gone already, that is what was asked for. */
export async function deleteDraft(
  port: ManagementPort,
  kind: EditableKind,
  id: string,
  draft: ConfigDraft,
): Promise<Exclude<ConfigOutcome, { kind: 'gone' }>> {
  const outcome = await change(port, kind, id, draft, (baseRevision) =>
    deleteEditableConfig(port, kind, id, baseRevision),
  );
  return outcome.kind === 'gone' ? { kind: 'done' } : outcome;
}

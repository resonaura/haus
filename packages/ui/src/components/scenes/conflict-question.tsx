/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { configFieldLabels, type EditableConfig, type EditableKind } from '@haus/core/transport';
import { EditorQuestion } from './editor-question.js';
import type { DraftQuestion } from './use-config-draft.js';

const list = (words: readonly string[]): string =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

export interface ConflictQuestionProps {
  readonly kind: EditableKind;
  readonly question: DraftQuestion;
  readonly draft: EditableConfig;
  readonly onSave: (config: EditableConfig) => void;
  readonly onUseTheirs: () => void;
  readonly onDeleteAnyway: () => void;
  readonly onSaveAsNew: () => void;
  readonly onDiscard: () => void;
  readonly onDismiss: () => void;
}

/** Tells what somebody else changed in the meantime, and offers every way out of it. */
export function ConflictQuestion({
  kind,
  question,
  draft,
  onSave,
  onUseTheirs,
  onDeleteAnyway,
  onSaveAsNew,
  onDiscard,
  onDismiss,
}: ConflictQuestionProps) {
  if (question.kind === 'gone')
    return (
      <EditorQuestion
        answers={[
          { label: `Save as a new ${kind}`, tone: 'main', onPress: onSaveAsNew },
          { label: 'Discard my changes', onPress: onDiscard },
        ]}
      >
        {`Someone removed this ${kind} while you were editing it.`}
      </EditorQuestion>
    );
  const { theirs, both, merged } = question.review;
  const changed = `Someone changed the ${list(configFieldLabels(theirs))} of this ${kind} in the meantime.`;
  if (question.asked === 'delete')
    return (
      <EditorQuestion
        answers={[
          { label: 'Delete anyway', tone: 'danger', onPress: onDeleteAnyway },
          { label: 'See their version', onPress: onUseTheirs },
          { label: 'Keep it', onPress: onDismiss },
        ]}
      >
        {changed}
      </EditorQuestion>
    );
  if (both.length === 0)
    return (
      <EditorQuestion
        answers={[
          { label: 'Save both', tone: 'main', onPress: () => onSave(merged) },
          { label: 'Use theirs', onPress: onUseTheirs },
        ]}
      >
        {`${changed} Your changes do not touch theirs.`}
      </EditorQuestion>
    );
  const mine: EditableConfig = { ...merged };
  for (const field of both) {
    if (draft[field] === undefined) delete mine[field];
    else mine[field] = draft[field];
  }
  return (
    <EditorQuestion
      answers={[
        { label: 'Replace with mine', tone: 'danger', onPress: () => onSave(mine) },
        { label: 'Use theirs', onPress: onUseTheirs },
      ]}
    >
      {`${changed} You both changed the ${list(configFieldLabels(both))}.`}
    </EditorQuestion>
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import {
  deleteDraft,
  isConfigConflict,
  readEditableDraft,
  saveDraft,
  type ConfigDraft,
  type ConfigOutcome,
  type EditableConfig,
  type EditableKind,
  type ManagementPort,
} from '@haus/core/transport';

/** An answer of the hub that a person has to look at before anything is written. */
export type DraftQuestion = Exclude<ConfigOutcome, { kind: 'done' }> & {
  readonly asked: 'save' | 'delete';
};

const text = (reason: unknown): string => {
  if (isConfigConflict(reason))
    return 'Something else changed on your Hub at the same time. Try again.';
  return reason instanceof Error ? reason.message : String(reason);
};

const newId = (kind: EditableKind, embedded: boolean): string =>
  embedded && kind === 'scene'
    ? String(Number.parseInt(crypto.randomUUID().slice(0, 8), 16) || 1)
    : `haus_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;

export interface ConfigDraftOptions {
  readonly kind: EditableKind;
  /** The item that is edited. Without it the draft is a new one. */
  readonly configId?: string;
  readonly existing: boolean;
  /** Shown where there is no hub to read from. */
  readonly fallback: EditableConfig;
  /** Revision of the whole configuration, on hubs that have one. */
  readonly configRevision?: string;
  readonly management?: ManagementPort;
  readonly onLoaded: (config: EditableConfig) => void;
  readonly onDone: () => void;
}

/** One draft of a scene or an automation, from opening to the answer of the hub. */
export function useConfigDraft({
  kind,
  configId,
  existing,
  fallback,
  configRevision,
  management,
  onLoaded,
  onDone,
}: ConfigDraftOptions) {
  const [id] = useState(() => configId || newId(kind, configRevision !== undefined));
  const [opened, setOpened] = useState<EditableConfig>();
  const [baseRevision, setBaseRevision] = useState<string>();
  const [loading, setLoading] = useState(existing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [question, setQuestion] = useState<DraftQuestion>();

  useEffect(() => {
    if (!existing) return;
    let active = true;
    if (!management) {
      onLoaded(fallback);
      setLoading(false);
      return;
    }
    void readEditableDraft(management, kind, id)
      .then((read) => {
        if (!active) return;
        setOpened(read.config);
        setBaseRevision(read.baseRevision);
        onLoaded(read.config);
      })
      .catch(() => {
        if (active)
          setError(
            'This integration does not store an editable configuration on Haus Hub. Create a new scene or automation; this original is left untouched.',
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // The draft is read once. What happens on the hub later is told when it is saved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existing, id, kind, management]);

  const run = async (asked: 'save' | 'delete', work: () => Promise<ConfigOutcome>) => {
    setError('');
    setQuestion(undefined);
    setBusy(true);
    try {
      const outcome = await work();
      if (outcome.kind === 'done') onDone();
      else setQuestion({ ...outcome, asked });
    } catch (reason) {
      setError(text(reason));
    } finally {
      setBusy(false);
    }
  };

  const save = (config: EditableConfig, over?: Omit<ConfigDraft, 'config'>) => {
    if (!management) {
      setError(
        'Connect your home to save this configuration. This preview has not changed any devices.',
      );
      return;
    }
    if (existing && !opened) {
      setError('This integration configuration cannot be overwritten.');
      return;
    }
    // The id of a new item is random, so a change elsewhere on the hub cannot concern it.
    const base = over ?? (existing ? { opened, baseRevision } : { baseRevision: configRevision });
    void run('save', () => saveDraft(management, kind, id, { ...base, config }));
  };

  const saveAsNew = ({ id: _id, haEntityId: _entity, ...config }: EditableConfig) => {
    if (!management) return;
    const fresh = newId(kind, configRevision !== undefined);
    void run('save', () =>
      saveDraft(management, kind, fresh, { config, baseRevision: configRevision }),
    );
  };

  const remove = (config: EditableConfig, over?: Omit<ConfigDraft, 'config'>) => {
    if (!management) return;
    void run('delete', () =>
      deleteDraft(management, kind, id, { ...(over ?? { opened, baseRevision }), config }),
    );
  };

  /** Goes on from the version on the hub. */
  const accept = (config: EditableConfig, revision?: string) => {
    setOpened(config);
    setBaseRevision(revision);
    setQuestion(undefined);
    onLoaded(config);
  };

  return {
    id,
    opened,
    loading,
    busy,
    error,
    question,
    setBusy,
    setError,
    save,
    saveAsNew,
    remove,
    accept,
    dismiss: () => setQuestion(undefined),
  };
}

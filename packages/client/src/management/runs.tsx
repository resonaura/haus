/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import type { RunOutcome } from '@haus/core/automation';
import type { ManagementPort } from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import { RunHistoryModal } from '@haus/ui/components';

const LOOK_AGAIN_MS = 5_000;

/** The history of one rule, or of all of them, read again while somebody looks at it. */
export function ConnectedRunHistory({
  management,
  snapshot,
  rule,
  onClose,
}: {
  readonly management: ManagementPort;
  readonly snapshot: Snapshot;
  readonly rule?: { readonly id: string; readonly name: string };
  readonly onClose: () => void;
}) {
  const [runs, setRuns] = useState<readonly RunOutcome[]>();
  const [error, setError] = useState('');
  const id = rule?.id;

  useEffect(() => {
    let open = true;
    const read = async () => {
      try {
        const answer = await management.management<{ runs: readonly RunOutcome[] }>({
          method: 'GET',
          path: id ? `haus/runs/${encodeURIComponent(id)}` : 'haus/runs',
        });
        if (!open) return;
        setRuns(answer.runs);
        setError('');
      } catch {
        if (open) setError('The Hub did not answer. Haus will ask again.');
      }
    };
    void read();
    const timer = setInterval(() => void read(), LOOK_AGAIN_MS);
    return () => {
      open = false;
      clearInterval(timer);
    };
  }, [id, management]);

  const nameOf = (entityId: string): string | undefined => {
    const name = snapshot.states.find((state) => state.entity_id === entityId)?.attributes
      .friendly_name;
    return typeof name === 'string' ? name : undefined;
  };
  return (
    <RunHistoryModal
      title={rule?.name ?? 'Everything that ran'}
      runs={runs}
      error={error || undefined}
      nameOf={nameOf}
      onClose={onClose}
    />
  );
}

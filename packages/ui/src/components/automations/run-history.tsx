/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describeRun, type RunOutcome, type RunStatus } from '@haus/core/automation';
import { colorToken, insets, pct, px } from '@kgx/ir';
import { KgxDialog, KgxDivider, Row, Stack, Text, useKgxUi } from '@kgx/ui';
import { resolveColorToCss } from '@kgx/host';
import { formatRelativeTime } from '../../formatters/index.js';
import { UiIcon } from '../icon.js';
import type { UiIconName } from '../icons.js';

const LOOKS: Readonly<
  Record<RunStatus, { icon: UiIconName; color: 'success' | 'warning' | 'critical' | 'textMuted' }>
> = {
  done: { icon: 'check-circle', color: 'success' },
  partial: { icon: 'alert-circle', color: 'warning' },
  failed: { icon: 'x', color: 'critical' },
  running: { icon: 'clock-3', color: 'textMuted' },
  cancelled: { icon: 'x', color: 'textMuted' },
  unknown: { icon: 'circle-help', color: 'warning' },
};

const seconds = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;

function RunRow({
  run,
  nameOf,
}: {
  readonly run: RunOutcome;
  readonly nameOf: (entityId: string) => string | undefined;
}) {
  const { summary, problems } = describeRun(run, nameOf);
  const { theme } = useKgxUi();
  const { icon, color } = LOOKS[run.status];
  const facts = [
    summary,
    run.durationMs === undefined ? undefined : seconds(run.durationMs),
    run.startedAt ? formatRelativeTime(Date.parse(run.startedAt)) : undefined,
  ].filter(Boolean);
  return (
    <Row
      role="listitem"
      align="start"
      gapPx={12}
      style={{ layout: { width: pct(100), padding: insets(11, 2) } }}
    >
      <UiIcon name={icon} size={16} color={resolveColorToCss(colorToken(color), theme, false)} />
      <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
        <Text size={13} weight={600}>
          {(run.entityId && nameOf(run.entityId)) ?? 'A rule that is gone'}
        </Text>
        <Text size={11.5} tone="muted">
          {facts.join(' · ')}
        </Text>
        {problems.map((problem, index) => (
          <Text key={index} size={11.5} tone="secondary">
            {problem}
          </Text>
        ))}
      </Stack>
    </Row>
  );
}

/** The last runs of one rule or of all of them, and what each of them did not manage. */
export function RunHistoryModal({
  title,
  runs,
  error,
  nameOf,
  onClose,
}: {
  readonly title: string;
  /** Nothing while they are read. */
  readonly runs?: readonly RunOutcome[];
  readonly error?: string;
  readonly nameOf: (entityId: string) => string | undefined;
  readonly onClose: () => void;
}) {
  return (
    <KgxDialog size="md" title={title} subtitle="HISTORY" scrollable onClose={onClose}>
      {error ? (
        <Text role="alert" tone="critical" size={12.5}>
          {error}
        </Text>
      ) : !runs ? (
        <Text role="status" tone="muted" size={12.5}>
          Reading the history…
        </Text>
      ) : runs.length === 0 ? (
        <Text tone="muted" size={12.5}>
          Nothing has run since the Hub started.
        </Text>
      ) : (
        <Stack role="list" ariaLabel="Runs" gapPx={0} style={{ layout: { width: pct(100) } }}>
          {runs.map((run, index) => (
            <Stack key={run.id} gapPx={0}>
              {index > 0 && <KgxDivider />}
              <RunRow run={run} nameOf={nameOf} />
            </Stack>
          ))}
        </Stack>
      )}
    </KgxDialog>
  );
}

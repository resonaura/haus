/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  formatBytes,
  formatServiceCpuPercent,
  type ServerServiceManager,
  type ServerServiceRow,
} from '@haus/core/transport';
import { insets, pct, px } from '@kgx/ir';
import { Box, KgxButton, Row, Stack, Text } from '@kgx/ui';
import { UiIcon } from '../../icon.js';
import { ServerUsageGauge } from '../server-visuals.js';

export function managerDisplayName(manager: ServerServiceManager): string {
  if (manager === 'docker') return 'Docker';
  if (manager === 'pm2') return 'PM2';
  return 'System Services';
}

type Inspect = (service: ServerServiceRow, mode: 'logs' | 'terminal') => void;

function ServiceActions({
  service,
  onInspect,
}: {
  readonly service: ServerServiceRow;
  readonly onInspect: Inspect;
}) {
  const id = service.rawId ?? service.id;
  return (
    <>
      <KgxButton
        id={`service-logs-${id}`}
        variant="plain"
        size="sm"
        aria-label={`Live logs for ${service.name}`}
        onPress={() => onInspect(service, 'logs')}
      >
        <Row align="center" gapPx={5}>
          <UiIcon name="file-text" size={13} />
          <Text size={11.5}>Logs</Text>
        </Row>
      </KgxButton>
      {service.manager === 'docker' && (
        <KgxButton
          id={`service-terminal-${id}`}
          variant="plain"
          size="sm"
          disabled={!service.running}
          aria-label={`Open terminal in ${service.name}`}
          onPress={() => onInspect(service, 'terminal')}
        >
          <Row align="center" gapPx={5}>
            <UiIcon name="terminal" size={13} />
            <Text size={11.5}>Terminal</Text>
          </Row>
        </KgxButton>
      )}
    </>
  );
}

const statusTone = (service: ServerServiceRow) =>
  service.attention ? 'critical' : service.running ? 'primary' : 'muted';

function ServiceColumns({
  service,
  trailing,
  onInspect,
}: {
  readonly service: ServerServiceRow;
  readonly trailing: string;
  readonly onInspect?: Inspect;
}) {
  return (
    <Row align="center" gapPx={12} style={{ layout: { flexShrink: 0 } }}>
      <Stack gapPx={1} style={{ layout: { width: px(96) } }}>
        <Text
          size={11.5}
          weight={500}
          tone={statusTone(service)}
          style={{ typography: { size: 11.5, maxLines: 1 } }}
        >
          {service.status}
        </Text>
        {service.statusDetail && service.statusDetail !== service.status ? (
          <Text size={10} tone="muted" style={{ typography: { size: 10, maxLines: 1 } }}>
            {service.statusDetail}
          </Text>
        ) : null}
      </Stack>
      <Text
        size={11.5}
        tone="muted"
        style={{
          layout: { width: px(58) },
          typography: { size: 11.5, tabularNums: true, align: 'right' },
        }}
      >
        {formatServiceCpuPercent(service.cpuPercent)}
      </Text>
      <Text
        size={11.5}
        tone="muted"
        style={{
          layout: { width: px(70) },
          typography: { size: 11.5, tabularNums: true, align: 'right' },
        }}
      >
        {formatBytes(service.memoryBytes)}
      </Text>
      <Text
        size={11}
        tone="muted"
        style={{ layout: { width: px(124) }, typography: { size: 11, maxLines: 1 } }}
      >
        {trailing}
      </Text>
      {onInspect && (
        <Row
          align="center"
          justify="end"
          gapPx={4}
          style={{ layout: { width: px(158), flexShrink: 0 } }}
        >
          <ServiceActions service={service} onInspect={onInspect} />
        </Row>
      )}
    </Row>
  );
}

/** One service: a line of columns, or on a narrow screen the same facts in two short lines. */
export function ServiceRow({
  service,
  narrow,
  totalMemoryBytes,
  trailing,
  onInspect,
}: {
  readonly service: ServerServiceRow;
  readonly narrow: boolean;
  readonly totalMemoryBytes: number | null;
  readonly trailing: string;
  readonly onInspect?: Inspect;
}) {
  return (
    <Stack
      gapPx={8}
      style={{ layout: { width: pct(100), minHeight: px(58), padding: insets(9, 0) } }}
    >
      <Row align="center" justify="between" gapPx={12} style={{ layout: { width: pct(100) } }}>
        <Row align="center" gapPx={12} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
          <Box style={{ layout: { width: px(48), flexShrink: 0 } }}>
            <ServerUsageGauge
              cpuPercent={service.cpuPercent}
              memoryBytes={service.memoryBytes}
              totalMemoryBytes={totalMemoryBytes}
              inactive={service.manager === 'docker' && !service.running}
              size={40}
            />
          </Box>
          <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Text size={13} weight={600} style={{ typography: { size: 13, maxLines: 1 } }}>
              {service.name}
            </Text>
            <Text size={11} tone="muted" style={{ typography: { size: 11, maxLines: 1 } }}>
              {service.subtitle || managerDisplayName(service.manager)}
            </Text>
          </Stack>
        </Row>
        {narrow ? (
          <Stack align="end" gapPx={2} style={{ layout: { flexShrink: 0 } }}>
            <Text size={11.5} weight={500} tone={statusTone(service)}>
              {service.status}
            </Text>
            <Text size={11} tone="muted" style={{ typography: { tabularNums: true } }}>
              {`${formatServiceCpuPercent(service.cpuPercent)} · ${formatBytes(service.memoryBytes)}`}
            </Text>
          </Stack>
        ) : (
          <ServiceColumns service={service} trailing={trailing} onInspect={onInspect} />
        )}
      </Row>
      {narrow && onInspect && (
        <Row gapPx={6} style={{ layout: { padding: insets(0, 0, 0, 60) } }}>
          <ServiceActions service={service} onInspect={onInspect} />
        </Row>
      )}
    </Stack>
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  colorToken,
  corners,
  insets,
  mixColor,
  pct,
  px,
  transparentColor,
} from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { useHausUi } from '../../primitives/context.js';
import { Box, Pressable, Row, Stack, Text } from '../../primitives/elements.js';
import { GlassRim } from '../../primitives/glass-rim.js';
import { HausSpinner } from '../../primitives/spinner.js';
import { resolveColorToCss } from '../../renderers/contract.js';
import { ManagementStatusPill, type ManagementPillTone } from '../brand/glass-controls.js';
import { UiIcon } from '../icon.js';
import { onboardingListItemMotion } from './motion.js';
import { formatHostLabel } from './parts.js';
import type { DiscoveredHomeServer } from './types.js';

function targetBadge(
  server: DiscoveredHomeServer,
  explicitHa: boolean,
): {
  readonly label: string;
  readonly tone: ManagementPillTone;
  readonly showDot?: boolean;
} | null {
  if (explicitHa || server.targetType === 'home-assistant') {
    return { label: 'Home Assistant', tone: 'neutral' };
  }
  if (server.targetType === 'home-network') {
    const count = server.hubCount && server.hubCount > 1 ? server.hubCount : 2;
    return { label: `Mesh · ${count} Hubs`, tone: 'accent', showDot: true };
  }
  if (server.targetType === 'home') {
    return { label: 'Home', tone: 'success', showDot: true };
  }
  if (server.targetType === 'standalone-hub') {
    return { label: 'New Hub', tone: 'neutral' };
  }
  return null;
}

function targetSubtitle(server: DiscoveredHomeServer, explicitHa: boolean): string {
  const host = formatHostLabel(server.url);
  if (explicitHa || server.targetType === 'home-assistant') return host;
  if (server.targetType === 'home-network') {
    const names = server.memberNames?.filter(Boolean) ?? [];
    return names.length > 1 ? `Mesh: ${names.join(' · ')}` : `Automatic Hub mesh · ${host}`;
  }
  if (server.targetType === 'home') return `Configured home · ${host}`;
  if (server.targetType === 'standalone-hub') return `Set up as a new home · ${host}`;
  return host;
}

function targetIcon(
  server: DiscoveredHomeServer,
  explicitHa: boolean,
): 'wifi' | 'layers' | 'server' | 'house' {
  if (explicitHa || server.targetType === 'home-assistant') return 'wifi';
  if (server.targetType === 'home-network') return 'layers';
  if (server.targetType === 'standalone-hub') return 'server';
  return 'house';
}

export function DiscoveredHomeCard({
  server,
  explicitHa,
  index = 0,
  isCurrent = false,
  disabled,
  onSelect,
}: {
  readonly server: DiscoveredHomeServer;
  readonly explicitHa: boolean;
  readonly index?: number;
  readonly isCurrent?: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
}) {
  const { theme, viewport } = useHausUi();
  const dark = theme.mode === 'dark';
  const badge = targetBadge(server, explicitHa);
  const actionLabel = isCurrent
    ? 'Current'
    : !explicitHa && server.targetType === 'standalone-hub'
      ? 'Set up'
      : 'Connect';
  const inactive = disabled || isCurrent;
  const mutedCss = resolveColorToCss(colorToken('textMuted'), theme, false);

  return (
    <Box motion={onboardingListItemMotion(index)} style={{ layout: { width: pct(100) } }}>
      <Pressable
        id={`discovered-${server.id}`}
        disabled={inactive}
        onActivate={onSelect}
        style={{
          layout: {
            position: 'relative',
            display: 'flex',
            direction: 'row',
            alignItems: 'center',
            width: pct(100),
            padding: insets(10, 14),
            gap: px(12),
            overflow: 'hidden',
          },
          material: new SolidMaterial(colorToken('surface')),
          border: { width: 1, color: colorToken('border') },
          corners: corners(16),
          cursor: inactive ? 'default' : 'pointer',
          opacity: disabled ? 0.55 : isCurrent ? 0.78 : 1,
          transitionMs: 160,
          states: inactive
            ? undefined
            : {
                hover: {
                  material: new SolidMaterial(
                    mixColor(colorToken('surface'), colorToken('ink'), dark ? 0.06 : 0.03),
                  ),
                },
                pressed: { transform: { scale: 0.99 } },
              },
        }}
      >
        <Box
          style={{
            layout: {
              width: px(38),
              height: px(38),
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(12),
          }}
        >
          <UiIcon name={targetIcon(server, explicitHa)} size={18} strokeWidth={1.8} />
        </Box>
        <Stack gapPx={3} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
          <Row align="center" gapPx={7} wrap>
            <Text size={13.5} weight={600} style={{ typography: { maxLines: 1, truncate: true } }}>
              {server.name}
            </Text>
            {badge && (
              <ManagementStatusPill label={badge.label} tone={badge.tone} showDot={badge.showDot} />
            )}
          </Row>
          <Text size={11.5} tone="muted" style={{ typography: { maxLines: 1, truncate: true } }}>
            {targetSubtitle(server, explicitHa)}
          </Text>
        </Stack>
        <Row align="center" gapPx={4} style={{ layout: { flexShrink: 0 } }}>
          <Text size={12} weight={500} tone={isCurrent ? 'muted' : 'secondary'}>
            {actionLabel}
          </Text>
          <UiIcon name={isCurrent ? 'check' : 'arrow-right'} size={14} color={mutedCss} />
        </Row>
        {!viewport.reducedTransparency && <GlassRim preset="card" radiusPx={15} opacity={0.34} />}
      </Pressable>
    </Box>
  );
}

export function DiscoveryEmptyCard({
  scanning,
  explicitHa,
}: {
  readonly scanning: boolean;
  readonly explicitHa: boolean;
}) {
  const { theme } = useHausUi();
  const dark = theme.mode === 'dark';
  const mutedCss = resolveColorToCss(colorToken('textMuted'), theme, false);

  return (
    <Row
      align="center"
      gapPx={12}
      style={{
        layout: {
          width: pct(100),
          padding: insets(14, 16),
        },
        material: new SolidMaterial(
          mixColor(transparentColor, colorToken('ink'), dark ? 0.035 : 0.025),
        ),
        border: { width: 1, color: colorToken('borderSubtle') },
        corners: corners(16),
      }}
    >
      <Box
        style={{
          layout: {
            width: px(36),
            height: px(36),
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          corners: corners(11),
        }}
      >
        {scanning ? (
          <HausSpinner id="discovery-empty-spinner" size={18} label="Scanning local network" />
        ) : (
          <UiIcon name="radar" size={17} color={mutedCss} />
        )}
      </Box>
      <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
        <Text size={12.5} weight={600}>
          {scanning
            ? explicitHa
              ? 'Scanning for Home Assistant…'
              : 'Scanning your local network…'
            : explicitHa
              ? 'No Home Assistant found automatically'
              : 'No Homes found automatically'}
        </Text>
        <Text size={11.5} tone="muted" style={{ typography: { size: 11.5, lineHeight: 1.4 } }}>
          {scanning
            ? 'Make sure this device and your server are on the same network.'
            : 'Check that your server is powered on, or enter its address below.'}
        </Text>
      </Stack>
    </Row>
  );
}

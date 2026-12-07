/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import {
  colorToken,
  corners,
  insets,
  mixColor,
  pct,
  px,
  rgba,
  transparentColor,
} from '../../ir/geometry.js';
import { GradientMaterial, SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { useHausUi } from '../../primitives/context.js';
import { Box, Heading, Pressable, Row, Stack, Text, TextInput } from '../../primitives/elements.js';
import { GlassRim } from '../../primitives/glass-rim.js';
import { resolveColorToCss } from '../../renderers/contract.js';
import { composeStyles } from '../../styles/sheet.js';
import { ManagementStatusPill } from '../brand/glass-controls.js';
import { UiIcon } from '../icon.js';
import type { UiIconName } from '../icons.js';
import { ONBOARDING_ALERT_MOTION } from './motion.js';
import type { OnboardingSessionSummary } from './types.js';

export function formatHostLabel(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export function OnboardingBrandHero({
  icon = 'house',
  tone = 'neutral',
  title,
  subtitle,
  step,
  centered = false,
}: {
  readonly icon?: UiIconName;
  readonly tone?: 'neutral' | 'warning' | 'danger';
  readonly title: string;
  readonly subtitle?: string;
  readonly step?: { readonly current: number; readonly total: number; readonly label: string };
  readonly centered?: boolean;
}) {
  const { theme, viewport } = useHausUi();
  const dark = theme.mode === 'dark';
  const iconColor =
    tone === 'danger'
      ? resolveColorToCss(colorToken('critical'), theme, false)
      : tone === 'warning'
        ? resolveColorToCss(colorToken('warning'), theme, false)
        : resolveColorToCss(colorToken('textPrimary'), theme, false);

  const emblemBg =
    tone === 'danger'
      ? new SolidMaterial(rgba(239, 68, 68, dark ? 0.16 : 0.1))
      : tone === 'warning'
        ? new SolidMaterial(rgba(245, 158, 11, dark ? 0.16 : 0.1))
        : new GradientMaterial(
            [
              {
                offset: 0,
                color: mixColor(
                  colorToken('surfaceSecondary'),
                  colorToken('ink'),
                  dark ? 0.08 : 0.02,
                ),
              },
              { offset: 1, color: colorToken('surface') },
            ],
            160,
            'linear',
          );

  const emblemBorder =
    tone === 'danger'
      ? rgba(239, 68, 68, 0.34)
      : tone === 'warning'
        ? rgba(245, 158, 11, 0.34)
        : colorToken('border');

  const emblem = (
    <Box
      style={{
        layout: {
          position: 'relative',
          width: px(centered ? 56 : 50),
          height: px(centered ? 56 : 50),
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          overflow: 'hidden',
        },
        material: emblemBg,
        border: { width: 1, color: emblemBorder },
        corners: corners(centered ? 18 : 16),
      }}
    >
      <UiIcon name={icon} size={centered ? 26 : 23} strokeWidth={1.65} color={iconColor} />
      {!viewport.reducedTransparency && (
        <GlassRim preset="control" radiusPx={centered ? 17 : 15} opacity={0.5} />
      )}
    </Box>
  );

  if (centered) {
    return (
      <Stack align="center" gapPx={12} style={{ layout: { width: pct(100) } }}>
        {emblem}
        <Stack align="center" gapPx={6} style={{ layout: { width: pct(100) } }}>
          <Heading
            level={1}
            size={21}
            weight={600}
            style={{ typography: { size: 21, weight: 600, align: 'center', lineHeight: 1.2 } }}
          >
            {title}
          </Heading>
          {subtitle && (
            <Text
              size={13}
              tone="muted"
              style={{ typography: { size: 13, align: 'center', lineHeight: 1.5 } }}
            >
              {subtitle}
            </Text>
          )}
        </Stack>
      </Stack>
    );
  }

  return (
    <Stack gapPx={10} style={{ layout: { width: pct(100) } }}>
      {step && (
        <Row align="center" gapPx={8}>
          <ManagementStatusPill label={`Step ${step.current} of ${step.total}`} tone="accent" />
          <Text size={11.5} tone="muted">
            {step.label}
          </Text>
        </Row>
      )}
      <Row align="center" gapPx={14} style={{ layout: { width: pct(100) } }}>
        {emblem}
        <Stack gapPx={3} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
          <Heading
            level={2}
            size={20}
            weight={600}
            style={{ typography: { size: 20, weight: 600, lineHeight: 1.2 } }}
          >
            {title}
          </Heading>
          {subtitle && (
            <Text size={12.5} tone="muted" style={{ typography: { size: 12.5, lineHeight: 1.45 } }}>
              {subtitle}
            </Text>
          )}
        </Stack>
      </Row>
    </Stack>
  );
}

export function OnboardingAlert({
  tone = 'critical',
  message,
  role = 'alert',
}: {
  readonly tone?: 'critical' | 'warning' | 'info';
  readonly message: string;
  readonly role?: 'alert' | 'status';
}) {
  const { theme } = useHausUi();
  const dark = theme.mode === 'dark';

  const palette =
    tone === 'critical'
      ? {
          bg: rgba(239, 68, 68, dark ? 0.14 : 0.09),
          border: rgba(239, 68, 68, dark ? 0.34 : 0.28),
          fg: dark ? rgba(252, 165, 165, 1) : rgba(185, 28, 28, 1),
          icon: 'alert-circle' as UiIconName,
        }
      : tone === 'warning'
        ? {
            bg: rgba(245, 158, 11, dark ? 0.14 : 0.1),
            border: rgba(245, 158, 11, dark ? 0.34 : 0.28),
            fg: dark ? rgba(252, 211, 77, 1) : rgba(180, 83, 9, 1),
            icon: 'wifi' as UiIconName,
          }
        : {
            bg: mixColor(transparentColor, colorToken('ink'), dark ? 0.06 : 0.045),
            border: colorToken('border'),
            fg: colorToken('textSecondary'),
            icon: 'info' as UiIconName,
          };

  const iconCss = resolveColorToCss(palette.fg, theme, false);

  return (
    <Row
      role={role}
      motion={ONBOARDING_ALERT_MOTION}
      align="start"
      gapPx={10}
      style={{
        layout: {
          width: pct(100),
          padding: insets(11, 13),
        },
        material: new SolidMaterial(palette.bg),
        border: { width: 1, color: palette.border },
        corners: corners(14),
      }}
    >
      <Box style={{ layout: { padding: insets(1, 0, 0, 0), flexShrink: 0 } }}>
        <UiIcon name={palette.icon} size={16} color={iconCss} />
      </Box>
      <Text
        size={12.5}
        style={{
          layout: { flexGrow: 1, minWidth: px(0) },
          typography: { size: 12.5, lineHeight: 1.45, color: palette.fg },
        }}
      >
        {message}
      </Text>
    </Row>
  );
}

export function OnboardingActiveSessionBanner({
  session,
}: {
  readonly session: OnboardingSessionSummary;
}) {
  const { theme } = useHausUi();
  const dark = theme.mode === 'dark';

  return (
    <Row
      id="onboarding-current-session"
      align="center"
      justify="between"
      gapPx={12}
      style={{
        layout: {
          width: pct(100),
          padding: insets(10, 14),
        },
        material: new SolidMaterial(
          mixColor(transparentColor, colorToken('ink'), dark ? 0.045 : 0.03),
        ),
        border: { width: 1, color: colorToken('borderSubtle') },
        corners: corners(16),
      }}
    >
      <Row align="center" gapPx={10} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
        <Box
          ariaHidden
          style={{
            layout: { width: px(8), height: px(8), flexShrink: 0 },
            material: new SolidMaterial(rgba(52, 211, 153, 1)),
            corners: corners(999, 'round'),
          }}
        />
        <Stack gapPx={1} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
          <Text size={12.5} weight={600} style={{ typography: { maxLines: 1, truncate: true } }}>
            {session.name ?? 'Connected Home'}
          </Text>
          <Text size={11} tone="muted" mono style={{ typography: { maxLines: 1, truncate: true } }}>
            {formatHostLabel(session.url)}
          </Text>
        </Stack>
      </Row>
      <ManagementStatusPill
        label={session.kind === 'home-assistant' ? 'Home Assistant' : 'Connected'}
        tone="success"
      />
    </Row>
  );
}

export function OnboardingField({
  id,
  label,
  value,
  placeholder,
  hint,
  icon,
  mono = false,
  autoFocus = false,
  disabled = false,
  maxLength,
  customStyle,
  onChange,
  onSubmit,
  trailing,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly placeholder: string;
  readonly hint?: string;
  readonly icon: UiIconName;
  readonly mono?: boolean;
  readonly autoFocus?: boolean;
  readonly disabled?: boolean;
  readonly maxLength?: number;
  readonly customStyle?: UiStyleSpec;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly trailing?: ReactNode;
}) {
  const { theme, viewport } = useHausUi();
  const mutedCss = resolveColorToCss(colorToken('textMuted'), theme, false);

  return (
    <Stack gapPx={6} style={{ layout: { width: pct(100) } }}>
      <Text
        semantic="label"
        htmlFor={id}
        size={12}
        weight={600}
        tone="secondary"
        style={{ typography: { size: 12, weight: 600 } }}
      >
        {label}
      </Text>
      <Box
        style={composeStyles(
          {
            layout: {
              position: 'relative',
              display: 'flex',
              direction: 'row',
              alignItems: 'center',
              gap: px(10),
              width: pct(100),
              minHeight: px(mono ? 46 : 42),
              padding: insets(0, 12),
              overflow: 'hidden',
            },
            material: new SolidMaterial(colorToken('surface')),
            border: { width: 1, color: colorToken('border') },
            corners: corners(14),
          },
          customStyle,
        )}
      >
        <Box ariaHidden style={{ layout: { flexShrink: 0, alignItems: 'center' } }}>
          <UiIcon name={icon} size={15} color={mutedCss} />
        </Box>
        <TextInput
          id={id}
          ariaLabel={label}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          maxLength={maxLength}
          onChange={onChange}
          onSubmit={onSubmit}
          style={{
            layout: { flexGrow: 1, minWidth: px(0), height: px(28) },
            material: new SolidMaterial(transparentColor),
            border: { width: 0, style: 'none', color: transparentColor },
            typography: {
              size: mono ? 15 : 13.5,
              fontFamily: mono ? 'mono' : 'sans',
              weight: mono ? 600 : 400,
              lineHeight: 1.3,
              color: colorToken('textPrimary'),
            },
          }}
        />
        {trailing}
        {value.length > 0 && !disabled && (
          <Pressable
            ariaLabel={`Clear ${label.toLowerCase()}`}
            onActivate={() => onChange('')}
            style={{
              layout: {
                width: px(22),
                height: px(22),
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              },
              corners: corners(999, 'round'),
              states: { hover: { material: new SolidMaterial(colorToken('surfaceHover')) } },
            }}
          >
            <UiIcon name="x" size={13} color={mutedCss} />
          </Pressable>
        )}
        {!customStyle && !viewport.reducedTransparency && (
          <GlassRim preset="card" radiusPx={13} opacity={0.3} />
        )}
      </Box>
      {hint && (
        <Text
          semantic="p"
          className="input-hint"
          size={11.5}
          tone="muted"
          style={{ typography: { size: 11.5, lineHeight: 1.4 } }}
        >
          {hint}
        </Text>
      )}
    </Stack>
  );
}

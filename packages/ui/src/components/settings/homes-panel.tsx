/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState } from 'react';
import { colorToken, corners, insets, pct, px, SolidMaterial } from '@kgx/ir';
import { Box, KgxButton, Row, Select, Stack, Text } from '@kgx/ui';
import { UiIcon } from '../icon.js';

/** One of the homes that this device is let into. */
export interface DeviceHome {
  readonly id: string;
  readonly kind: 'haus-hub' | 'home-assistant';
  readonly name: string;
  readonly url: string;
  /** The one on the screen. */
  readonly open: boolean;
}

export interface DeviceHomesPort {
  readonly homes: readonly DeviceHome[];
  readonly onOpen: (id: string) => void;
  /** Signs out of it on this device. The home itself goes on. */
  readonly onForget: (id: string) => void;
  readonly onAdd?: () => void;
}

/** Two homes may have the same name, and then the address tells them apart. */
export function homeLabel(home: DeviceHome, homes: readonly DeviceHome[]): string {
  const twin = homes.some(({ id, name }) => id !== home.id && name === home.name);
  return twin ? `${home.name} · ${home.url.replace(/^https?:\/\//, '')}` : home.name;
}

/** The homes of this device: which one is open, going to another, and leaving one. */
export function HomesPanel({
  homes,
  busy = false,
  onOpen,
  onForget,
  onAdd,
}: DeviceHomesPort & { readonly busy?: boolean }) {
  const [leaving, setLeaving] = useState<string>();
  return (
    <Stack
      style={{
        layout: { width: pct(100), padding: insets(20), gap: px(14) },
        material: new SolidMaterial(colorToken('card')),
        border: { width: 1, color: colorToken('border') },
        corners: corners(24),
      }}
    >
      <Row justify="between" gapPx={12} wrap>
        <Text size={16} weight={600}>
          Homes on this device
        </Text>
        {onAdd && (
          <KgxButton id="homes-add" size="sm" variant="plain" disabled={busy} onPress={onAdd}>
            <Row gapPx={6}>
              <UiIcon name="plus" size={14} />
              <Text size={12.5}>Add a home</Text>
            </Row>
          </KgxButton>
        )}
      </Row>
      {homes.map((home) => (
        <Row
          key={home.id}
          justify="between"
          gapPx={12}
          wrap
          style={{ layout: { width: pct(100) } }}
        >
          <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Text size={14} weight={600}>
              {home.name}
            </Text>
            <Text size={12} tone="secondary">
              {[
                home.open ? 'Open now' : undefined,
                home.kind === 'home-assistant' ? 'Home Assistant' : 'Haus Hub',
                home.url.replace(/^https?:\/\//, ''),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </Stack>
          {leaving === home.id ? (
            <Row gapPx={8}>
              {/* What stays is where the finger is, so a second tap by mistake changes nothing. */}
              <KgxButton
                id={`home-leave-${home.id}`}
                size="sm"
                variant="danger"
                disabled={busy}
                aria-label={`Sign out of ${home.name} on this device`}
                onPress={() => {
                  setLeaving(undefined);
                  onForget(home.id);
                }}
              >
                Sign out
              </KgxButton>
              <KgxButton
                size="sm"
                variant="plain"
                aria-label={`Stay in ${home.name}`}
                onPress={() => setLeaving(undefined)}
              >
                Cancel
              </KgxButton>
            </Row>
          ) : (
            <Row gapPx={8}>
              {!home.open && (
                <KgxButton
                  id={`home-open-${home.id}`}
                  size="sm"
                  variant="filled"
                  disabled={busy}
                  aria-label={`Open ${home.name}`}
                  onPress={() => onOpen(home.id)}
                >
                  Open
                </KgxButton>
              )}
              <KgxButton
                id={`home-leave-ask-${home.id}`}
                size="sm"
                variant="plain"
                disabled={busy}
                aria-label={`Leave ${home.name}`}
                onPress={() => setLeaving(home.id)}
              >
                Leave
              </KgxButton>
            </Row>
          )}
        </Row>
      ))}
    </Stack>
  );
}

/** Goes from one home to another without opening the settings. Nothing where there is only one. */
export function HomeSwitcher({
  homes,
  busy = false,
  onOpen,
}: Pick<DeviceHomesPort, 'homes' | 'onOpen'> & { readonly busy?: boolean }) {
  const current = homes.find((home) => home.open);
  if (homes.length < 2 || !current) return null;
  return (
    <Box style={{ layout: { minWidth: px(120), maxWidth: px(220) } }}>
      <Select
        id="home-switcher"
        aria-label="Home"
        value={current.id}
        items={homes.map((home) => ({ value: home.id, label: homeLabel(home, homes) }))}
        disabled={busy}
        onChange={onOpen}
      />
    </Box>
  );
}

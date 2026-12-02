/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useRef, useState } from 'react';
import {
  createRemote,
  createRemoteItemId,
  keyEntries,
  keysForSignal,
  sameKeyRef,
  type RemoteKeyEntry,
  type RemoteKeyRef,
  type RemoteLayout,
  type RingDirection,
} from '@haus/core/remote';
import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { GlassRim } from '../../primitives/glass-rim.js';
import { Box, HausButton, Heading, Pressable, Row, Stack, Text } from '../../primitives/index.js';
import { useHausUi } from '../../primitives/context.js';
import { resolveColorToCss } from '../../renderers/contract.js';
import { UiIcon } from '../icon.js';
import { RemoteCanvas } from './canvas.js';
import { RemoteEditor } from './editor.js';
import { RemoteGlyph } from './glyph.js';
import { remoteButtonCorners, remoteKeyGlassRimProps } from './keys.js';
import { remoteTonePalette } from './tone.js';
import type { RemotesPort } from './types.js';

const FLASH_MS = 450;

const RING_LABELS: Readonly<Record<RingDirection, string>> = {
  up: 'Up',
  right: 'Right',
  down: 'Down',
  left: 'Left',
  center: 'OK',
};

const card = {
  material: new SolidMaterial(colorToken('surfaceSecondary')),
  border: { width: 1, color: colorToken('border') },
  corners: corners(17, 'superellipse', 1.4),
} as const;

/** The whole Remotes screen. Clients only provide a `RemotesPort`. */
export function RemotesWorkspace({ port }: { readonly port: RemotesPort }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ remote: RemoteLayout; isNew: boolean } | null>(null);
  const [flash, setFlash] = useState<{ code?: string; ref?: RemoteKeyRef } | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const seen = useRef<Record<string, string> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const remote = port.remotes.find((candidate) => candidate.id === selectedId) ?? port.remotes[0];
  const online = port.devices.filter((device) => device.online).length;

  useEffect(() => () => clearTimeout(timer.current), []);

  const lit = (next: { code?: string; ref?: RemoteKeyRef }) => {
    clearTimeout(timer.current);
    setFlash(next);
    timer.current = setTimeout(() => setFlash(null), FLASH_MS);
  };

  // Light up keys when a physical remote button arrives (the first snapshot is only a baseline).
  useEffect(() => {
    const current = Object.fromEntries(
      Object.entries(port.receptions).map(([id, reception]) => [
        id,
        `${reception.seq}:${reception.code}`,
      ]),
    );
    const previous = seen.current;
    seen.current = current;
    if (!previous || !remote) return;
    for (const [id, fingerprint] of Object.entries(current)) {
      if (previous[id] === fingerprint) continue;
      if (remote.deviceId && remote.deviceId !== id) continue;
      const code = port.receptions[id]?.code;
      if (code) {
        lit({ code });
        if (!remote.listen && keysForSignal(remote, code).some((entry) => entry.key.binding)) {
          setNotice(
            'Matched physical button, but “Physical remote” is Off for this remote. Turn it on above to run scenes.',
          );
        } else {
          setNotice('');
        }
      }
    }
  }, [port.receptions, remote]);

  if (editing) {
    return (
      <RemoteEditor
        key={editing.remote.id}
        remote={editing.remote}
        isNew={editing.isNew}
        port={port}
        onClose={() => {
          if (editing.isNew) setSelectedId(editing.remote.id);
          setEditing(null);
        }}
      />
    );
  }

  const create = () =>
    setEditing({
      remote: { ...createRemote(createRemoteItemId('r'), 'Remote'), listen: true },
      isNew: true,
    });

  const toggleListen = () => {
    if (!remote || !port.canEdit) return;
    setError('');
    setNotice('');
    const { listen: _previous, ...rest } = remote;
    void Promise.resolve(port.onSave(remote.listen ? rest : { ...rest, listen: true })).catch(
      (cause: unknown) =>
        setError(cause instanceof Error ? cause.message : 'Could not update remote.'),
    );
  };

  const press = (ref: RemoteKeyRef) => {
    if (!remote) return;
    setError('');
    lit({ ref });
    void port.onRun(remote, ref).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : 'The key could not run.');
    });
  };

  return (
    <Stack gapPx={14} style={{ layout: { width: pct(100) } }}>
      <Row
        align="center"
        justify="between"
        gapPx={12}
        wrap
        style={{ layout: { width: pct(100), padding: insets(14, 18) }, ...card }}
      >
        <Row align="center" gapPx={12} style={{ layout: { flexGrow: 1, minWidth: px(240) } }}>
          <Box
            style={{
              layout: {
                width: px(38),
                height: px(38),
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              },
              material: new SolidMaterial(colorToken('accent', 0.16)),
              corners: corners(12, 'superellipse', 1.4),
            }}
          >
            <UiIcon name="radio" size={20} />
          </Box>
          <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Text size={14.5} weight={600}>
              Remotes
            </Text>
            <Text size={11.5} tone="muted" style={{ typography: { lineHeight: 1.4 } }}>
              {online === 0
                ? 'No IR receiver is online.'
                : `${online} IR receiver${online === 1 ? '' : 's'} online. Press a key to run it, or use your physical remote.`}
            </Text>
          </Stack>
        </Row>
        <HausButton
          id="remote-create"
          variant="secondary"
          size="sm"
          disabled={!port.canEdit}
          onPress={create}
        >
          <UiIcon name="plus" size={14} />
          <Text size={12}>New remote</Text>
        </HausButton>
      </Row>

      {port.remotes.length > 1 && (
        <Row gapPx={8} wrap role="tablist" ariaLabel="Remotes">
          {port.remotes.map((candidate) => {
            const active = candidate.id === remote?.id;
            return (
              <Pressable
                key={candidate.id}
                id={`remote-tab-${candidate.id}`}
                role="tab"
                ariaSelected={active}
                ariaLabel={candidate.name}
                style={{
                  layout: {
                    display: 'flex',
                    direction: 'row',
                    alignItems: 'center',
                    gap: px(8),
                    height: px(32),
                    padding: { top: px(0), bottom: px(0), left: px(11), right: px(13) },
                  },
                  material: new SolidMaterial(
                    active ? colorToken('accent', 0.18) : colorToken('controlFill'),
                  ),
                  border: { width: 1, color: active ? colorToken('accent') : colorToken('border') },
                  corners: corners(16, 'round'),
                  cursor: 'pointer',
                }}
                onActivate={() => setSelectedId(candidate.id)}
              >
                <RemoteGlyph name={candidate.icon ?? 'tv'} size={15} />
                <Text size={12.5} weight={500}>
                  {candidate.name}
                </Text>
              </Pressable>
            );
          })}
        </Row>
      )}

      {error && (
        <Text role="alert" tone="critical" size={12.5}>
          {error}
        </Text>
      )}
      {notice && !error && (
        <Text role="status" size={12.5} style={{ typography: { color: colorToken('warning') } }}>
          {notice}
        </Text>
      )}

      {remote ? (
        <Stack gapPx={18} style={{ layout: { width: pct(100), padding: insets(20, 22) }, ...card }}>
          <Row gapPx={12} justify="between" wrap style={{ layout: { width: pct(100) } }}>
            <Row gapPx={10}>
              <RemoteGlyph name={remote.icon ?? 'tv'} size={18} />
              <Heading level={3} size={15.5} weight={600}>
                {remote.name}
              </Heading>
              <Text size={11.5} tone="muted">
                {`${remote.columns}×${remote.rows}`}
              </Text>
            </Row>
            <Row gapPx={8}>
              <HausButton
                id="remote-listen-toggle"
                variant={remote.listen ? 'secondary' : 'outline'}
                size="sm"
                disabled={!port.canEdit}
                onPress={toggleListen}
              >
                <UiIcon name="radio" size={14} />
                <Text size={12}>{remote.listen ? 'Physical: On' : 'Physical: Off'}</Text>
              </HausButton>
              <HausButton
                id="remote-edit"
                variant="secondary"
                size="sm"
                disabled={!port.canEdit}
                onPress={() => {
                  setNotice('');
                  setEditing({ remote, isNew: false });
                }}
              >
                <UiIcon name="pencil" size={14} />
                <Text size={12}>Edit layout</Text>
              </HausButton>
            </Row>
          </Row>
          {remote.items.length === 0 ? (
            <Stack align="center" gapPx={8} style={{ layout: { padding: insets(24, 10) } }}>
              <UiIcon name="layout-grid" size={26} />
              <Text size={12.5} tone="muted">
                This remote is empty. Edit the layout to add buttons.
              </Text>
            </Stack>
          ) : (
            <Row gapPx={20} align="start" wrap style={{ layout: { width: pct(100) } }}>
              <Box
                style={{
                  layout: {
                    padding: insets(10),
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  },
                  material: new SolidMaterial(colorToken('surfaceElevated')),
                  border: { width: 1, color: colorToken('border') },
                  corners: corners(16, 'superellipse', 1.4),
                }}
              >
                <RemoteCanvas
                  layout={remote}
                  mode="view"
                  cell={22}
                  gap={4}
                  flashSignal={flash?.code ?? null}
                  flashRef={flash?.ref ?? null}
                  onKey={press}
                />
              </Box>
              <RemoteLinkedBadges remote={remote} port={port} flash={flash} />
            </Row>
          )}
        </Stack>
      ) : (
        <Stack
          align="center"
          gapPx={10}
          style={{ layout: { width: pct(100), padding: insets(40, 20) }, ...card }}
        >
          <UiIcon name="radio" size={30} />
          <Heading level={3} size={16} weight={600}>
            Your remotes live here
          </Heading>
          <Text size={12.5} tone="muted" style={{ typography: { align: 'center' } }}>
            Design a layout, learn buttons from your physical remote, and give each key a scene or
            automation.
          </Text>
          <HausButton id="remote-create-empty" size="sm" disabled={!port.canEdit} onPress={create}>
            <UiIcon name="plus" size={14} />
            <Text size={12}>Create your first remote</Text>
          </HausButton>
        </Stack>
      )}
    </Stack>
  );
}

function RemoteLinkedBadges({
  remote,
  port,
  flash,
}: {
  readonly remote: RemoteLayout;
  readonly port: RemotesPort;
  readonly flash: { code?: string; ref?: RemoteKeyRef } | null;
}) {
  const { theme } = useHausUi();
  const receiver = remote.deviceId
    ? port.devices.find((candidate) => candidate.id === remote.deviceId)
    : undefined;
  const receiverOnline = receiver ? receiver.online : port.devices.some((d) => d.online);
  const receiverLabel = receiver
    ? receiver.name
    : remote.deviceId
      ? 'Unknown receiver'
      : 'Any IR receiver';

  const linked = keyEntries(remote).filter(
    (
      entry,
    ): entry is RemoteKeyEntry & {
      readonly key: { readonly binding: NonNullable<RemoteKeyEntry['key']['binding']> };
    } => Boolean(entry.key.binding),
  );
  const flashingKeys = flash?.code ? keysForSignal(remote, flash.code).map((e) => e.ref) : [];

  return (
    <Stack gapPx={12} style={{ layout: { flexGrow: 1, minWidth: px(220) } }}>
      <Row gapPx={8} wrap>
        <Row
          gapPx={6}
          style={{
            layout: {
              padding: { top: px(5), bottom: px(5), left: px(10), right: px(11) },
            },
            material: new SolidMaterial(colorToken('surfaceElevated')),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(14, 'round'),
          }}
        >
          <Box
            ariaHidden
            style={{
              layout: { width: px(6), height: px(6), flexShrink: 0 },
              material: new SolidMaterial(colorToken(receiverOnline ? 'success' : 'offline')),
              corners: corners(3, 'round'),
            }}
          />
          <Text size={11.5} weight={500} tone="secondary">
            {receiverLabel}
          </Text>
        </Row>
      </Row>

      {linked.length > 0 ? (
        <Stack gapPx={8}>
          <Text
            size={11}
            weight={600}
            tone="muted"
            style={{ typography: { uppercase: true, letterSpacing: 0.4 } }}
          >
            Linked scenes
          </Text>
          <Row gapPx={8} wrap>
            {linked.map((entry) => {
              const item = remote.items.find((candidate) => candidate.id === entry.ref.itemId);
              const shape = item?.type === 'button' ? (item.shape ?? 'circle') : 'circle';
              const palette = remoteTonePalette(entry.key.tone);
              const glyphColor = resolveColorToCss(palette.foreground, theme, false);
              const target = port.targets.find(
                (candidate) => candidate.entityId === entry.key.binding.entityId,
              );
              const active =
                sameKeyRef(flash?.ref, entry.ref) ||
                flashingKeys.some((candidate) => sameKeyRef(candidate, entry.ref));
              const shortText =
                entry.key.label ?? (entry.ref.direction ? RING_LABELS[entry.ref.direction] : '');

              return (
                <Row
                  key={`${entry.ref.itemId}-${entry.ref.direction ?? ''}`}
                  gapPx={8}
                  style={{
                    layout: {
                      padding: { top: px(5), bottom: px(5), left: px(6), right: px(11) },
                    },
                    material: new SolidMaterial(colorToken('surfaceElevated')),
                    border: {
                      width: 1,
                      color: active ? colorToken('accent') : colorToken('border'),
                    },
                    corners: corners(16, 'round'),
                  }}
                >
                  <Box
                    ariaHidden
                    dataAttrs={{ 'data-haus-glass-rim': 'managed' }}
                    style={{
                      layout: {
                        position: 'relative',
                        width: px(22),
                        height: px(22),
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        overflow: 'hidden',
                      },
                      material: new SolidMaterial(palette.fill),
                      border: { width: 1, color: palette.border },
                      corners: remoteButtonCorners(shape, 22, 22),
                    }}
                  >
                    {entry.key.icon ? (
                      <RemoteGlyph name={entry.key.icon} size={12} color={glyphColor} />
                    ) : shortText ? (
                      <Text
                        size={9.5}
                        weight={600}
                        style={{ typography: { color: palette.foreground } }}
                      >
                        {shortText.slice(0, 2)}
                      </Text>
                    ) : (
                      <Box
                        style={{
                          layout: { width: px(5), height: px(5) },
                          material: new SolidMaterial(palette.foreground),
                          corners: corners(3, 'round'),
                        }}
                      />
                    )}
                    <GlassRim {...remoteKeyGlassRimProps(shape, 22, 22, entry.key.tone, active)} />
                  </Box>
                  <Text size={12} weight={500}>
                    {target?.label ?? entry.key.binding.entityId}
                  </Text>
                </Row>
              );
            })}
          </Row>
        </Stack>
      ) : (
        <Text size={12} tone="muted">
          No scenes linked yet. Edit layout to bind a button.
        </Text>
      )}
    </Stack>
  );
}

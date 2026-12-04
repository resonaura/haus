/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  addButton,
  addRing,
  createRemoteItemId,
  findSignalConflicts,
  getKey,
  moveItem,
  REMOTE_LIMITS,
  removeItem,
  resizeGrid,
  resizeItem,
  updateButtonShape,
  updateKey,
  type PlacementOption,
  type RemoteKey,
  type RemoteKeyRef,
  type RemoteLayout,
} from '@haus/core/remote';
import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { HausButton, HausSegmentedControl, Row, Stack, Text } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { RemoteCanvas } from './canvas.js';
import { RemotePlacementChooser } from './fields.js';
import { RemoteItemGeometry } from './geometry.js';
import { RemoteKeyInspector } from './inspector.js';
import { RemoteSettings } from './settings.js';
import type { RemotesPort } from './types.js';

const LEARN_QUIET_MS = 900;
const LEARN_MAX_MS = 4000;

const RING_DIRECTION_TITLES = {
  up: 'Up',
  right: 'Right',
  down: 'Down',
  left: 'Left',
  center: 'OK (centre)',
} as const;

const panel = {
  material: new SolidMaterial(colorToken('surfaceSecondary')),
  border: { width: 1, color: colorToken('border') },
  corners: corners(17, 'superellipse', 1.4),
} as const;

export function RemoteEditor({
  remote,
  isNew,
  port,
  onClose,
}: {
  readonly remote: RemoteLayout;
  readonly isNew: boolean;
  readonly port: RemotesPort;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState(remote);
  const [selected, setSelected] = useState<RemoteKeyRef | null>(null);
  const [placingAt, setPlacingAt] = useState<{ readonly col: number; readonly row: number } | null>(
    null,
  );
  const [moving, setMoving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [learning, setLearning] = useState<false | 'replace' | 'append'>(false);
  const [heard, setHeard] = useState<string[]>([]);
  const baseline = useRef<Record<string, string>>({});
  const heardRef = useRef<string[]>([]);
  const modeRef = useRef<'replace' | 'append'>('replace');
  const targetRef = useRef<RemoteKeyRef | null>(null);
  const quiet = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cap = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const dirty = isNew || JSON.stringify(draft) !== JSON.stringify(remote);
  const item = selected
    ? draft.items.find((candidate) => candidate.id === selected.itemId)
    : undefined;
  const key = selected ? getKey(draft, selected) : undefined;
  const scope = useMemo(
    () => port.devices.filter((device) => !draft.deviceId || device.id === draft.deviceId),
    [draft.deviceId, port.devices],
  );
  const canTransmit = scope.some((device) => device.canTransmit);
  const conflicts = useMemo(
    () =>
      selected && key?.signals?.length
        ? findSignalConflicts(
            [...port.remotes.filter((candidate) => candidate.id !== draft.id), draft],
            { remoteId: draft.id, ref: selected },
            key.signals,
          )
        : [],
    [draft, key?.signals, port.remotes, selected],
  );
  const learnBlocked = !scope.some((device) => device.online)
    ? 'No online IR receiver. Connect one to learn buttons.'
    : undefined;

  const fingerprint = (id: string) => {
    const reception = port.receptions[id];
    return reception ? `${reception.seq}:${reception.code}` : '';
  };

  const clearTimers = () => {
    clearTimeout(quiet.current);
    clearTimeout(cap.current);
  };

  /** Applies what was heard: replaces the key's codes or appends to them. */
  const finishLearning = () => {
    clearTimers();
    const codes = heardRef.current;
    const target = targetRef.current;
    setLearning(false);
    if (!target || codes.length === 0) return;
    setDraft((current) =>
      updateKey(current, target, (existing) => {
        const merged =
          modeRef.current === 'append' ? [...(existing.signals ?? []), ...codes] : [...codes];
        return { ...existing, signals: [...new Set(merged)].slice(0, REMOTE_LIMITS.maxSignals) };
      }),
    );
    setNotice(`Learned ${codes.length} code${codes.length === 1 ? '' : 's'}.`);
  };

  const cancelLearning = () => {
    clearTimers();
    heardRef.current = [];
    setHeard([]);
    setLearning(false);
  };

  const startLearning = (mode: 'replace' | 'append') => {
    if (!selected) return;
    baseline.current = Object.fromEntries(
      scope.map((device) => [device.id, fingerprint(device.id)]),
    );
    heardRef.current = [];
    modeRef.current = mode;
    targetRef.current = selected;
    setHeard([]);
    setNotice('');
    setLearning(mode);
  };

  // A held button (or a remote whose repeat frame differs from its first) produces several
  // receptions: collect every distinct code until the remote has been quiet for a moment.
  useEffect(() => {
    if (!learning) return;
    for (const device of scope) {
      const reception = port.receptions[device.id];
      if (!reception || fingerprint(device.id) === baseline.current[device.id]) continue;
      baseline.current[device.id] = fingerprint(device.id);
      if (!heardRef.current.includes(reception.code)) {
        heardRef.current = [...heardRef.current, reception.code];
        setHeard(heardRef.current);
      }
      clearTimeout(quiet.current);
      quiet.current = setTimeout(finishLearning, LEARN_QUIET_MS);
      cap.current ??= setTimeout(finishLearning, LEARN_MAX_MS);
    }
    // `fingerprint` and `finishLearning` only read refs and `port.receptions`.
  }, [learning, port.receptions, scope]);

  useEffect(() => clearTimers, []);

  const select = (ref: RemoteKeyRef | null) => {
    setSelected(ref);
    setPlacingAt(null);
    setMoving(false);
    cancelLearning();
    setNotice('');
  };

  const apply = (next: RemoteLayout | null, failure: string): RemoteLayout | null => {
    if (!next) {
      setNotice(failure);
      return null;
    }
    setNotice('');
    setDraft(next);
    return next;
  };

  const onEmptyCell = (col: number, row: number) => {
    if (moving && selected) {
      if (apply(moveItem(draft, selected.itemId, col, row), 'It does not fit there.')) {
        setMoving(false);
      }
      return;
    }
    cancelLearning();
    setNotice('');
    setPlacingAt({ col, row });
  };

  const placeAtSlot = (option: PlacementOption) => {
    if (!placingAt || !option.fits) return;
    const id = createRemoteItemId();
    if (option.type === 'button') {
      if (apply(addButton(draft, id, placingAt), 'No room for a button there.')) {
        select({ itemId: id });
      }
      return;
    }
    if (
      apply(
        addRing(draft, id, option.size, placingAt),
        `A ${option.size}×${option.size} ring does not fit there.`,
      )
    ) {
      select({ itemId: id, direction: 'center' });
    }
  };

  const nudge = (dc: number, dr: number) => {
    if (item)
      apply(
        moveItem(draft, item.id, item.col + dc, item.row + dr),
        'Blocked by another key or the edge.',
      );
  };

  const resize = (colSpan: number, rowSpan: number) => {
    if (item) apply(resizeItem(draft, item.id, { colSpan, rowSpan }), 'No room to resize.');
  };

  const changeKey = (next: RemoteKey) => {
    if (selected) setDraft(updateKey(draft, selected, () => next));
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      await port.onSave(draft);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the remote.');
    } finally {
      setSaving(false);
    }
  };

  const keyTitle =
    item?.type === 'ring' && selected?.direction
      ? `Ring · ${RING_DIRECTION_TITLES[selected.direction]}`
      : item?.type === 'button'
        ? 'Button'
        : '';

  return (
    <Stack gapPx={16} style={{ layout: { width: pct(100) } }}>
      <Row gapPx={10} justify="between" wrap>
        <Text size={12.5} tone="muted">
          {moving && selected
            ? 'Tap any + cell to move the selected key there.'
            : 'Tap any + cell to add a button or ring, or tap a key to edit it.'}
        </Text>
        <Row gapPx={8}>
          <HausButton
            id="remote-cancel"
            variant="plain"
            size="sm"
            disabled={saving}
            onPress={onClose}
          >
            <Text size={12}>{dirty ? 'Discard' : 'Close'}</Text>
          </HausButton>
          <HausButton
            id="remote-save"
            size="sm"
            disabled={saving || !dirty || !port.canEdit}
            onPress={() => void save()}
          >
            <UiIcon name="check" size={14} />
            <Text size={12}>{saving ? 'Saving…' : 'Save'}</Text>
          </HausButton>
        </Row>
      </Row>

      {error && (
        <Text role="alert" tone="critical" size={12.5}>
          {error}
        </Text>
      )}

      <Row gapPx={16} align="start" wrap>
        <Stack
          align="center"
          gapPx={12}
          style={{
            layout: { flexGrow: 1, minWidth: px(320), padding: insets(28, 20) },
            ...panel,
          }}
        >
          <RemoteCanvas
            layout={draft}
            mode="edit"
            cell={56}
            gap={8}
            selected={placingAt ? null : selected}
            selectedSlot={placingAt}
            onKey={select}
            onEmptyCell={onEmptyCell}
          />
          <Text size={11.5} tone="muted" style={{ typography: { align: 'center' } }}>
            {placingAt
              ? `Choose what to add at column ${placingAt.col + 1}, row ${placingAt.row + 1}.`
              : moving && selected
                ? 'Tap an empty + cell to move the selected key there.'
                : 'Tap + to add here, or tap an existing key to configure it.'}
          </Text>
          {notice && !selected && (
            <Text role="status" size={12} tone="muted">
              {notice}
            </Text>
          )}
        </Stack>

        <Stack
          gapPx={16}
          style={{ layout: { width: px(340), flexShrink: 0, padding: insets(18) }, ...panel }}
        >
          {placingAt ? (
            <RemotePlacementChooser
              layout={draft}
              slot={placingAt}
              onCancel={() => setPlacingAt(null)}
              onSelect={placeAtSlot}
            />
          ) : item && key && selected ? (
            <>
              <Row justify="between">
                <HausButton
                  id="remote-deselect"
                  variant="plain"
                  size="sm"
                  onPress={() => select(null)}
                >
                  <UiIcon name="chevron-left" size={14} />
                  <Text size={12}>Remote</Text>
                </HausButton>
                <HausButton
                  id="remote-item-delete"
                  variant="glass"
                  destructive
                  size="sm"
                  onPress={() => {
                    setDraft(removeItem(draft, item.id));
                    select(null);
                  }}
                >
                  <UiIcon name="trash-2" size={14} />
                  <Text size={12}>{item.type === 'ring' ? 'Delete ring' : 'Delete'}</Text>
                </HausButton>
              </Row>

              <RemoteItemGeometry
                item={item}
                moving={moving}
                onNudge={nudge}
                onResize={resize}
                onToggleMove={() => setMoving((current) => !current)}
              />

              {item.type === 'ring' && (
                <HausSegmentedControl
                  id="remote-ring-direction"
                  aria-label="Ring key"
                  value={selected.direction ?? 'center'}
                  options={(['up', 'right', 'down', 'left', 'center'] as const).map(
                    (direction) => ({
                      value: direction,
                      label:
                        direction === 'center'
                          ? 'OK'
                          : direction[0]?.toUpperCase() + direction.slice(1),
                    }),
                  )}
                  onChange={(direction) => select({ itemId: item.id, direction })}
                />
              )}

              <RemoteKeyInspector
                title={keyTitle}
                keyDef={key}
                targets={port.targets}
                learning={learning !== false}
                heard={heard}
                conflicts={conflicts}
                learnDisabledReason={learnBlocked}
                canTransmit={canTransmit}
                listening={draft.listen === true}
                shape={item.type === 'button' ? (item.shape ?? 'circle') : undefined}
                notice={notice}
                onChange={changeKey}
                onShape={
                  item.type === 'button'
                    ? (shape) => setDraft(updateButtonShape(draft, item.id, shape))
                    : undefined
                }
                onLearn={startLearning}
                onCancelLearn={cancelLearning}
                onTransmit={() => {
                  const signal = key.signals?.[0];
                  if (signal)
                    void Promise.resolve(port.onTransmit(draft.deviceId, signal)).catch(
                      (cause: unknown) =>
                        setNotice(cause instanceof Error ? cause.message : 'Could not send.'),
                    );
                }}
                onRunBinding={(binding) =>
                  void Promise.resolve(port.onRunBinding(binding)).catch((cause: unknown) =>
                    setNotice(cause instanceof Error ? cause.message : 'Could not run.'),
                  )
                }
                onEnableListen={() => setDraft({ ...draft, listen: true })}
              />
            </>
          ) : (
            <RemoteSettings
              remote={draft}
              devices={port.devices}
              canDelete={!isNew && port.canEdit}
              onChange={setDraft}
              onGrid={(columns, rows) => {
                const next = resizeGrid(draft, columns, rows);
                apply(next, 'Move or remove keys in the way before shrinking the grid.');
              }}
              onDelete={() => {
                void Promise.resolve(port.onDelete(draft.id)).then(onClose);
              }}
            />
          )}
        </Stack>
      </Row>
    </Stack>
  );
}

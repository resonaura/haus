/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useState } from 'react';
import type { RemoteBinding, RemoteBindingKind } from '@haus/core/remote';
import { colorToken, corners, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  HausSegmentedControl,
  Pressable,
  Row,
  Stack,
  Text,
  TextInput,
} from '../../primitives/index.js';
import type { RemoteTargetOption } from './types.js';

type Mode = 'none' | RemoteBindingKind;

/** Assigns a scene or automation to a key: pick the kind, filter, tap the target. */
export function RemoteBindingPicker({
  value,
  targets,
  onChange,
}: {
  readonly value?: RemoteBinding;
  readonly targets: readonly RemoteTargetOption[];
  readonly onChange: (binding: RemoteBinding | undefined) => void;
}) {
  const [query, setQuery] = useState('');
  const mode: Mode = value?.kind ?? 'none';
  const [browsing, setBrowsing] = useState<Mode>(mode);
  const kind = browsing === 'none' ? null : browsing;
  const options = useMemo(() => {
    if (!kind) return [];
    const needle = query.trim().toLowerCase();
    return targets
      .filter((target) => target.kind === kind)
      .filter(
        (target) => !needle || `${target.label} ${target.entityId}`.toLowerCase().includes(needle),
      )
      .slice(0, 60);
  }, [kind, query, targets]);
  const selected = value ? targets.find((target) => target.entityId === value.entityId) : undefined;

  return (
    <Stack gapPx={8}>
      <HausSegmentedControl<Mode>
        id="remote-binding-kind"
        aria-label="Action type"
        value={browsing}
        options={[
          { value: 'none', label: 'None' },
          { value: 'scene', label: 'Scene' },
          { value: 'automation', label: 'Automation' },
        ]}
        onChange={(next) => {
          setBrowsing(next);
          setQuery('');
          if (next === 'none') onChange(undefined);
          else if (value && value.kind !== next) onChange(undefined);
        }}
      />
      {kind && (
        <>
          {value && (
            <Text size={12} tone="secondary">
              Runs:{' '}
              <Text size={12} weight={600}>
                {selected?.label ?? value.entityId}
              </Text>
              {selected ? '' : ' (not found)'}
            </Text>
          )}
          <TextInput
            id="remote-binding-search"
            ariaLabel={`Search ${kind}s`}
            placeholder={`Find a ${kind}`}
            value={query}
            onChange={setQuery}
            style={{
              layout: {
                height: px(34),
                padding: { top: px(0), bottom: px(0), left: px(10), right: px(10) },
              },
              material: new SolidMaterial(colorToken('controlFill')),
              border: { width: 1, color: colorToken('border') },
              corners: corners(10),
              typography: { size: 12.5, color: colorToken('textPrimary') },
            }}
          />
          <Stack gapPx={4} style={{ layout: { maxHeight: px(176), overflow: 'auto' } }}>
            {options.map((target) => {
              const active = value?.entityId === target.entityId;
              return (
                <Pressable
                  key={target.entityId}
                  id={`remote-target-${target.entityId}`}
                  ariaPressed={active}
                  ariaLabel={target.label}
                  style={{
                    layout: {
                      display: 'flex',
                      direction: 'column',
                      gap: px(1),
                      padding: { top: px(7), bottom: px(7), left: px(10), right: px(10) },
                    },
                    material: new SolidMaterial(
                      active ? colorToken('accent', 0.18) : colorToken('controlFill'),
                    ),
                    border: {
                      width: 1,
                      color: active ? colorToken('accent') : colorToken('borderSubtle'),
                    },
                    corners: corners(10),
                    cursor: 'pointer',
                    states: {
                      hover: { material: new SolidMaterial(colorToken('controlFillHover')) },
                    },
                  }}
                  onActivate={() =>
                    onChange(active ? undefined : { kind: target.kind, entityId: target.entityId })
                  }
                >
                  <Text
                    size={12.5}
                    weight={600}
                    style={{ typography: { truncate: true, maxLines: 1 } }}
                  >
                    {target.label}
                  </Text>
                  {target.detail && (
                    <Text
                      size={11}
                      tone="muted"
                      style={{ typography: { truncate: true, maxLines: 1 } }}
                    >
                      {target.detail}
                    </Text>
                  )}
                </Pressable>
              );
            })}
            {options.length === 0 && (
              <Row>
                <Text size={12} tone="muted">
                  {targets.some((target) => target.kind === kind)
                    ? 'Nothing matches.'
                    : `No ${kind}s yet.`}
                </Text>
              </Row>
            )}
          </Stack>
        </>
      )}
    </Stack>
  );
}

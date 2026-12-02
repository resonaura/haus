/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState } from 'react';
import {
  REMOTE_LIMITS,
  type RemoteBinding,
  type RemoteButtonShape,
  type RemoteKey,
  type SignalConflict,
} from '@haus/core/remote';
import { colorToken, corners, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Box, HausButton, Pressable, Row, Stack, Text, TextInput } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { RemoteBindingPicker } from './binding.js';
import { Field, ShapeSwatches, ToneSwatches } from './fields.js';
import { RemoteGlyph } from './glyph.js';
import { RemoteIconPicker } from './picker.js';
import type { RemoteTargetOption } from './types.js';

export interface RemoteKeyInspectorProps {
  readonly title: string;
  readonly keyDef: RemoteKey;
  readonly targets: readonly RemoteTargetOption[];
  readonly learning: boolean;
  /** Codes heard so far during an active learn. */
  readonly heard: readonly string[];
  readonly conflicts: readonly SignalConflict[];
  readonly learnDisabledReason?: string;
  readonly canTransmit: boolean;
  readonly listening?: boolean;
  readonly shape?: RemoteButtonShape;
  readonly notice?: string;
  readonly onChange: (next: RemoteKey) => void;
  readonly onShape?: (shape: RemoteButtonShape) => void;
  readonly onLearn: (mode: 'replace' | 'append') => void;
  readonly onCancelLearn: () => void;
  readonly onTransmit: () => void;
  readonly onRunBinding: (binding: RemoteBinding) => void;
  readonly onEnableListen?: () => void;
}

function withoutKey<K extends keyof RemoteKey>(key: RemoteKey, name: K): RemoteKey {
  const { [name]: _removed, ...rest } = key;
  return rest as RemoteKey;
}

export function RemoteKeyInspector({
  title,
  keyDef,
  targets,
  learning,
  heard,
  conflicts,
  learnDisabledReason,
  canTransmit,
  listening = true,
  shape,
  notice,
  onChange,
  onShape,
  onLearn,
  onCancelLearn,
  onTransmit,
  onRunBinding,
  onEnableListen,
}: RemoteKeyInspectorProps) {
  const [iconsOpen, setIconsOpen] = useState(false);
  const signals = keyDef.signals ?? [];
  return (
    <Stack gapPx={16}>
      <Text size={14} weight={600}>
        {title}
      </Text>

      <Field label="Text">
        <TextInput
          id="remote-key-label"
          ariaLabel="Key text"
          placeholder="No text"
          value={keyDef.label ?? ''}
          onChange={(value) => {
            const label = value.slice(0, REMOTE_LIMITS.maxLabel);
            onChange(label ? { ...keyDef, label } : withoutKey(keyDef, 'label'));
          }}
          style={{
            layout: {
              height: px(34),
              padding: { top: px(0), bottom: px(0), left: px(10), right: px(10) },
            },
            material: new SolidMaterial(colorToken('controlFill')),
            border: { width: 1, color: colorToken('border') },
            corners: corners(10),
            typography: { size: 13, color: colorToken('textPrimary') },
          }}
        />
      </Field>

      <Field label="Icon">
        <Row gapPx={10}>
          <Box
            style={{
              layout: {
                width: px(40),
                height: px(40),
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              },
              material: new SolidMaterial(colorToken('controlFill')),
              border: { width: 1, color: colorToken('border') },
              corners: corners(12),
            }}
          >
            {keyDef.icon ? (
              <RemoteGlyph name={keyDef.icon} size={20} />
            ) : (
              <UiIcon name="minus" size={14} />
            )}
          </Box>
          <Text
            size={12.5}
            tone="secondary"
            style={{ layout: { flexGrow: 1 }, typography: { truncate: true } }}
          >
            {keyDef.icon ?? 'None'}
          </Text>
          <HausButton
            id="remote-icon-toggle"
            variant="secondary"
            size="sm"
            onPress={() => setIconsOpen(!iconsOpen)}
          >
            <Text size={12}>{iconsOpen ? 'Hide' : 'Choose'}</Text>
          </HausButton>
          {keyDef.icon && (
            <HausButton
              id="remote-icon-clear"
              aria-label="Remove icon"
              variant="secondary"
              size="sm"
              isIconOnly
              onPress={() => onChange(withoutKey(keyDef, 'icon'))}
            >
              <UiIcon name="x" size={13} />
            </HausButton>
          )}
        </Row>
        {iconsOpen && (
          <RemoteIconPicker
            value={keyDef.icon}
            onChange={(icon) => onChange(icon ? { ...keyDef, icon } : withoutKey(keyDef, 'icon'))}
          />
        )}
      </Field>

      <Field label="Colour">
        <ToneSwatches value={keyDef.tone} onChange={(tone) => onChange({ ...keyDef, tone })} />
      </Field>

      {shape !== undefined && onShape && (
        <Field label="Shape">
          <ShapeSwatches value={shape} onChange={onShape} />
        </Field>
      )}

      <Field label="Remote button">
        <Stack gapPx={8}>
          <Text size={12} tone="secondary">
            {learning
              ? heard.length
                ? `Heard ${heard.length} code${heard.length === 1 ? '' : 's'}. Keep holding, or let go to finish.`
                : 'Press and hold the button on your physical remote for about a second…'
              : signals.length
                ? 'Any of these codes triggers this key:'
                : 'Not learned. Learn a button to run this key from the physical remote.'}
          </Text>
          {(learning ? heard : signals).length > 0 && (
            <Row gapPx={6} wrap>
              {(learning ? heard : signals).map((code) => (
                <Row
                  key={code}
                  gapPx={4}
                  style={{
                    layout: {
                      height: px(26),
                      padding: {
                        top: px(0),
                        bottom: px(0),
                        left: px(9),
                        right: px(learning ? 9 : 4),
                      },
                    },
                    material: new SolidMaterial(colorToken('controlFill')),
                    border: { width: 1, color: colorToken('border') },
                    corners: corners(13, 'round'),
                  }}
                >
                  <Text size={11} mono>
                    {code}
                  </Text>
                  {!learning && (
                    <Pressable
                      id={`remote-signal-remove-${code}`}
                      ariaLabel={`Forget ${code}`}
                      style={{
                        layout: {
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: px(18),
                          height: px(18),
                        },
                        corners: corners(9, 'round'),
                        cursor: 'pointer',
                        states: {
                          hover: { material: new SolidMaterial(colorToken('controlFillHover')) },
                        },
                      }}
                      onActivate={() => {
                        const rest = signals.filter((candidate) => candidate !== code);
                        onChange(
                          rest.length
                            ? { ...keyDef, signals: rest }
                            : withoutKey(keyDef, 'signals'),
                        );
                      }}
                    >
                      <UiIcon name="x" size={11} />
                    </Pressable>
                  )}
                </Row>
              ))}
            </Row>
          )}
          <Row gapPx={8} wrap>
            {learning ? (
              <HausButton
                id="remote-learn-cancel"
                variant="primary"
                size="sm"
                onPress={onCancelLearn}
              >
                <UiIcon name="radio" size={14} />
                <Text size={12}>Listening… Cancel</Text>
              </HausButton>
            ) : (
              <>
                <HausButton
                  id="remote-learn"
                  variant="secondary"
                  size="sm"
                  disabled={Boolean(learnDisabledReason)}
                  title={learnDisabledReason}
                  onPress={() => onLearn('replace')}
                >
                  <UiIcon name="radio" size={14} />
                  <Text size={12}>{signals.length ? 'Learn again' : 'Learn'}</Text>
                </HausButton>
                {signals.length > 0 && signals.length < REMOTE_LIMITS.maxSignals && (
                  <HausButton
                    id="remote-learn-add"
                    variant="secondary"
                    size="sm"
                    disabled={Boolean(learnDisabledReason)}
                    onPress={() => onLearn('append')}
                  >
                    <UiIcon name="plus" size={13} />
                    <Text size={12}>Add code</Text>
                  </HausButton>
                )}
                {signals.length > 0 && canTransmit && (
                  <HausButton
                    id="remote-signal-send"
                    variant="secondary"
                    size="sm"
                    onPress={onTransmit}
                  >
                    <Text size={12}>Send IR</Text>
                  </HausButton>
                )}
              </>
            )}
          </Row>
          {learnDisabledReason && !learning && (
            <Text size={11.5} tone="muted">
              {learnDisabledReason}
            </Text>
          )}
          {!learning && (
            <Text size={11.5} tone="muted">
              Remotes often send a different code for the first press and for a held button. Hold
              the button while learning and both are saved.
            </Text>
          )}
          {conflicts.length > 0 && (
            <Stack gapPx={2} role="status">
              <Text
                size={11.5}
                weight={600}
                style={{ typography: { color: colorToken('warning') } }}
              >
                Shared code
              </Text>
              {conflicts.slice(0, 4).map((conflict) => (
                <Text
                  key={`${conflict.remoteId}-${conflict.ref.itemId}-${conflict.ref.direction ?? ''}`}
                  size={11.5}
                  tone="muted"
                >
                  {conflict.sameRemote
                    ? conflict.label
                    : `${conflict.remoteName} · ${conflict.label}`}{' '}
                  also uses {conflict.code}
                </Text>
              ))}
              <Text size={11.5} tone="muted">
                Every remote that listens runs its own match. Turn “Run keys from the physical
                remote” off on the one you do not want.
              </Text>
            </Stack>
          )}
        </Stack>
      </Field>

      <Field label="Scene or automation">
        <RemoteBindingPicker
          value={keyDef.binding}
          targets={targets}
          onChange={(binding) =>
            onChange(binding ? { ...keyDef, binding } : withoutKey(keyDef, 'binding'))
          }
        />
        {keyDef.binding && (
          <Stack gapPx={8}>
            <Row>
              <HausButton
                id="remote-binding-run"
                variant="secondary"
                size="sm"
                onPress={() => keyDef.binding && onRunBinding(keyDef.binding)}
              >
                <UiIcon name="play" size={13} />
                <Text size={12}>Test</Text>
              </HausButton>
            </Row>
            {!listening && onEnableListen && (
              <Stack gapPx={6}>
                <Text size={11.5} style={{ typography: { color: colorToken('warning') } }}>
                  Physical remote listening is Off, so hardware presses only highlight on screen.
                </Text>
                <Row>
                  <HausButton
                    id="remote-enable-listen"
                    variant="secondary"
                    size="sm"
                    onPress={onEnableListen}
                  >
                    <UiIcon name="radio" size={13} />
                    <Text size={12}>Turn on physical remote</Text>
                  </HausButton>
                </Row>
              </Stack>
            )}
          </Stack>
        )}
      </Field>

      {notice && (
        <Text role="status" size={12} tone="muted">
          {notice}
        </Text>
      )}
    </Stack>
  );
}

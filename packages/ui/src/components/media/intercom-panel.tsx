/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useState } from 'react';
import {
  evaluateIntercomDuplexCapability,
  type IntercomEndpointDescriptor,
  type IntercomMode,
  type IntercomSessionState,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Box, Grid, HausButton, Pressable, Row, Stack, Text } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { MediaMeterLeaf } from './meter-bar.js';

export interface ActiveIntercomUiSession {
  readonly callId: string;
  readonly destinationIds: readonly string[];
  readonly mode: IntercomMode;
  readonly state: IntercomSessionState;
  readonly microphoneActive: boolean;
  readonly muted: boolean;
  readonly voiceLevel: number;
  readonly playbackDucked: boolean;
}

export interface IntercomWorkspacePanelProps {
  readonly endpoints: readonly IntercomEndpointDescriptor[];
  readonly activeSession?: ActiveIntercomUiSession;
  readonly incomingCallFrom?: string;
  readonly microphonePermissionGranted: boolean;
  readonly onRequestMicPermission?: () => void;
  readonly onStartSession: (destinationIds: readonly string[], mode: IntercomMode) => void;
  readonly onEngagePushToTalk?: () => void;
  readonly onReleasePushToTalk?: () => void;
  readonly onToggleMute?: (muted: boolean) => void;
  readonly onEndSession?: () => void;
  readonly onEmergencyStop?: () => void;
  readonly onAcceptIncoming?: () => void;
}

export function IntercomWorkspacePanel({
  endpoints,
  activeSession,
  incomingCallFrom,
  microphonePermissionGranted,
  onRequestMicPermission,
  onStartSession,
  onEngagePushToTalk,
  onReleasePushToTalk,
  onToggleMute,
  onEndSession,
  onEmergencyStop,
  onAcceptIncoming,
}: IntercomWorkspacePanelProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mode, setMode] = useState<IntercomMode>('announce');

  const toggleTarget = (id: string) => {
    setSelectedIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const micLive = Boolean(activeSession?.microphoneActive && !activeSession.muted);

  return (
    <Stack id="haus-intercom-panel" gapPx={14} style={{ layout: { width: pct(100) } }}>
      <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
        <Stack gapPx={2}>
          <Text size={10} weight={600} tone="muted">
            HAUS INTERCOM
          </Text>
          <Text size={18} weight={600}>
            Talk to any room, Hub, or entryway
          </Text>
        </Stack>
        {onEmergencyStop && activeSession && (
          <HausButton
            id="intercom-emergency-stop"
            size="sm"
            variant="secondary"
            onPress={onEmergencyStop}
          >
            End all immediately
          </HausButton>
        )}
      </Row>

      {/* Unhideable live microphone privacy indicator */}
      {micLive && (
        <Row
          role="status"
          align="center"
          justify="between"
          style={{
            layout: { width: pct(100), padding: insets(10, 14) },
            material: new SolidMaterial(rgba(255, 69, 58, 0.18)),
            border: { width: 1, color: rgba(255, 69, 58, 0.5) },
            corners: corners(14),
          }}
        >
          <Row align="center" gapPx={8}>
            <UiIcon name="mic" size={16} />
            <Text size={12.5} weight={600}>
              Microphone Live · Transmitting voice
            </Text>
            {activeSession?.playbackDucked && (
              <Text size={11} tone="muted">
                · Room music ducked
              </Text>
            )}
          </Row>
          <Row align="center" gapPx={3} ariaHidden>
            {[0.4, 0.75, 1.0, 0.75, 0.4].map((w, idx) => (
              <Box
                key={idx}
                style={{
                  layout: {
                    width: px(3),
                    height: px(4 + 14 * Math.min(1, activeSession?.voiceLevel ?? 0.5) * w),
                  },
                  corners: corners(2),
                  material: new SolidMaterial(rgba(255, 69, 58, 1)),
                  transitionMs: 60,
                }}
              />
            ))}
          </Row>
        </Row>
      )}

      {incomingCallFrom && (
        <Row
          role="alert"
          justify="between"
          align="center"
          style={{
            layout: { width: pct(100), padding: insets(12, 14) },
            material: new SolidMaterial(rgba(48, 209, 88, 0.16)),
            border: { width: 1, color: rgba(48, 209, 88, 0.45) },
            corners: corners(14),
          }}
        >
          <Stack gapPx={2}>
            <Text size={13} weight={600}>
              Incoming Intercom from {incomingCallFrom}
            </Text>
            <Text size={11} tone="muted">
              Microphone stays muted until you respond.
            </Text>
          </Stack>
          <Row gapPx={8}>
            {onAcceptIncoming && (
              <HausButton
                id="intercom-accept-incoming"
                size="sm"
                variant="primary"
                onPress={onAcceptIncoming}
              >
                Respond
              </HausButton>
            )}
            {onEndSession && (
              <HausButton
                id="intercom-decline-incoming"
                size="sm"
                variant="outline"
                onPress={onEndSession}
              >
                Dismiss
              </HausButton>
            )}
          </Row>
        </Row>
      )}

      {!microphonePermissionGranted && (
        <Row
          justify="between"
          align="center"
          style={{
            layout: { width: pct(100), padding: insets(10, 12) },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(12),
          }}
        >
          <Text size={12} tone="muted">
            Microphone access is required before starting an announcement or call.
          </Text>
          {onRequestMicPermission && (
            <HausButton
              id="intercom-grant-mic"
              size="sm"
              variant="secondary"
              onPress={onRequestMicPermission}
            >
              Allow microphone
            </HausButton>
          )}
        </Row>
      )}

      <Grid columns={3} gapPx={8}>
        {(
          [
            { id: 'announce', label: 'Announce', desc: 'One-way broadcast' },
            { id: 'push-to-talk', label: 'Push to Talk', desc: 'Hold Space or button' },
            { id: 'two-way-full-duplex', label: 'Two-Way Call', desc: 'Echo-cancelled talk' },
          ] as const
        ).map((item) => {
          const active = mode === item.id;
          return (
            <Pressable
              key={item.id}
              id={`intercom-mode-${item.id}`}
              ariaPressed={active}
              onActivate={() => setMode(item.id)}
              style={{
                layout: { padding: insets(10), direction: 'column', gap: px(2) },
                material: new SolidMaterial(
                  active ? rgba(10, 132, 255, 0.16) : colorToken('surfaceSecondary'),
                ),
                border: {
                  width: 1,
                  color: active ? rgba(10, 132, 255, 0.45) : colorToken('borderSubtle'),
                },
                corners: corners(12),
              }}
            >
              <Text size={12.5} weight={600}>
                {item.label}
              </Text>
              <Text size={10.5} tone="muted">
                {item.desc}
              </Text>
            </Pressable>
          );
        })}
      </Grid>

      <Stack gapPx={6} style={{ layout: { width: pct(100) } }}>
        <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
          <Text size={11} weight={600} tone="muted">
            DESTINATIONS ({selectedIds.length} SELECTED)
          </Text>
          {endpoints.length > 1 && (
            <Pressable
              id="intercom-select-all"
              onActivate={() =>
                setSelectedIds(
                  selectedIds.length === endpoints.length ? [] : endpoints.map((e) => e.id),
                )
              }
            >
              <Text size={11} tone="muted">
                {selectedIds.length === endpoints.length ? 'Clear all' : 'All rooms'}
              </Text>
            </Pressable>
          )}
        </Row>

        <Grid columns={2} gapPx={8}>
          {endpoints.map((ep) => {
            const selected = selectedIds.includes(ep.id);
            const duplex = evaluateIntercomDuplexCapability(ep);
            return (
              <Pressable
                key={ep.id}
                id={`intercom-ep-${ep.id}`}
                role="checkbox"
                ariaChecked={selected}
                disabled={!duplex.canAnnounce}
                onActivate={() => toggleTarget(ep.id)}
                style={{
                  layout: {
                    display: 'flex',
                    direction: 'row',
                    alignItems: 'center',
                    justifyContent: 'between',
                    padding: insets(10, 12),
                  },
                  material: new SolidMaterial(
                    selected ? rgba(48, 209, 88, 0.14) : colorToken('surfaceSecondary'),
                  ),
                  border: {
                    width: 1,
                    color: selected ? rgba(48, 209, 88, 0.42) : colorToken('borderSubtle'),
                  },
                  corners: corners(14),
                  opacity: duplex.canAnnounce ? 1 : 0.45,
                }}
              >
                <Row align="center" gapPx={8} style={{ pointerEvents: 'none' }}>
                  <UiIcon
                    name={
                      ep.kind === 'camera' ? 'camera' : ep.kind === 'hub' ? 'server' : 'speaker'
                    }
                    size={16}
                  />
                  <Stack gapPx={1}>
                    <Text size={12.5} weight={600}>
                      {ep.name}
                    </Text>
                    <Text size={10.5} tone="muted">
                      {!ep.available
                        ? 'Unavailable'
                        : duplex.canFullDuplexWithAec
                          ? 'Two-way · Echo cancelled'
                          : duplex.canHalfDuplex
                            ? 'Push-to-talk'
                            : 'Announce only (speaker)'}
                    </Text>
                  </Stack>
                </Row>
                {selected && <UiIcon name="check" size={14} />}
              </Pressable>
            );
          })}
        </Grid>
      </Stack>

      {activeSession && <MediaMeterLeaf routeId={activeSession.callId} compact />}

      {activeSession ? (
        <Row justify="between" align="center" gapPx={10} style={{ layout: { width: pct(100) } }}>
          {activeSession.mode === 'push-to-talk' ? (
            <Box
              id="intercom-ptt-hold"
              role="button"
              tabIndex={0}
              ariaLabel="Hold to talk (or press Spacebar to toggle)"
              onPointerDown={onEngagePushToTalk}
              onPointerUpEvent={() => onReleasePushToTalk?.()}
              onPointerCancel={() => onReleasePushToTalk?.()}
              onPointerLeave={onReleasePushToTalk}
              onBlurCapture={() => onReleasePushToTalk?.()}
              onPress={() => (micLive ? onReleasePushToTalk?.() : onEngagePushToTalk?.())}
              onKeyDown={(ev) => {
                if (ev.key === 'Escape') onReleasePushToTalk?.();
                else if (ev.key === ' ' || ev.key === 'Enter') {
                  if (micLive) onReleasePushToTalk?.();
                  else onEngagePushToTalk?.();
                }
              }}
              style={{
                layout: {
                  flexGrow: 1,
                  padding: insets(12, 16),
                  alignItems: 'center',
                  justifyContent: 'center',
                },
                cursor: 'pointer',
                material: new SolidMaterial(
                  micLive ? rgba(255, 69, 58, 0.85) : colorToken('surface'),
                ),
                border: { width: 1, color: colorToken('border') },
                corners: corners(14),
              }}
            >
              <Text size={13} weight={600}>
                {micLive ? 'Speaking… Release to listen' : 'Hold to Talk'}
              </Text>
            </Box>
          ) : (
            onToggleMute && (
              <HausButton
                id="intercom-mute-toggle"
                size="md"
                variant={activeSession.muted ? 'secondary' : 'outline'}
                onPress={() => onToggleMute(!activeSession.muted)}
              >
                <Row align="center" gapPx={6}>
                  <UiIcon name={activeSession.muted ? 'mic-off' : 'mic'} size={15} />
                  <Text size={12.5}>{activeSession.muted ? 'Unmute mic' : 'Mute mic'}</Text>
                </Row>
              </HausButton>
            )
          )}

          {onEndSession && (
            <HausButton id="intercom-end-call" size="md" variant="primary" onPress={onEndSession}>
              End communication
            </HausButton>
          )}
        </Row>
      ) : (
        <Row justify="end" style={{ layout: { width: pct(100) } }}>
          <HausButton
            id="intercom-start"
            size="md"
            variant="primary"
            disabled={!microphonePermissionGranted || selectedIds.length === 0}
            onPress={() => onStartSession(selectedIds, mode)}
          >
            <Row align="center" gapPx={6}>
              <UiIcon name="mic" size={15} color="#ffffff" />
              <Text size={13}>
                {mode === 'announce'
                  ? 'Start announcement'
                  : mode === 'push-to-talk'
                    ? 'Connect Push-to-Talk'
                    : 'Start two-way call'}
              </Text>
            </Row>
          </HausButton>
        </Row>
      )}
    </Stack>
  );
}

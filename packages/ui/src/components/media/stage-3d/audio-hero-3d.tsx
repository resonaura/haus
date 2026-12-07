/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  DeviceAudioProfile,
  IntercomEndpointDescriptor,
  PhysicalMediaDevice,
  UnifiedNowPlayingSession,
} from '@haus/core/media';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  ThreeCanvas,
  type CanvasHandle,
  type ThreeFrameContext,
  type ThreeSceneContext,
  type ThreeTapEvent,
} from '../../../canvas/index.js';
import { colorToken, corners, insets, pct, px } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { Box, Row, Text } from '../../../primitives/index.js';
import { useHausUi } from '../../../primitives/context.js';
import type { ActiveIntercomUiSession } from '../intercom-panel.js';
import { getRouteMeter, subscribeRouteMeter } from '../meter-bar.js';
import {
  buildOverviewSpeakerSlots,
  inferDeviceSpeakerForm,
  type OverviewSpeakerSlot,
} from './layout.js';
import {
  buildStudioLightingGroup,
  buildStudioRoom,
  type StudioRoomElements,
} from './room-scene.js';
import { SpeakerAssetPool, type SpeakerRigHandle } from './speaker-mesh.js';
import { deriveStagePalette } from './theme-palette.js';

export interface AudioWorkspaceStage3dProps {
  readonly tab: 'now-playing' | 'destinations' | 'groups' | 'bluetooth' | 'intercom' | 'receivers';
  readonly devices: readonly PhysicalMediaDevice[];
  readonly deviceProfiles?: Readonly<Record<string, DeviceAudioProfile>>;
  readonly selectedDeviceIds: readonly string[];
  readonly activeSessions: readonly UnifiedNowPlayingSession[];
  readonly intercomEndpoints: readonly IntercomEndpointDescriptor[];
  readonly activeIntercom?: ActiveIntercomUiSession;
  readonly onToggleDevice?: (deviceId: string) => void;
}

interface BuiltOverview {
  readonly lights: THREE.Group;
  readonly pool: SpeakerAssetPool;
  readonly room: StudioRoomElements;
  readonly speakers: Map<string, SpeakerRigHandle>;
  readonly hitMeshes: THREE.Object3D[];
}

/**
 * Theme-matched 3D acoustic topology view for explicit speaker/intercom stage previews.
 * Uses width-aware spacing so soundbars and speakers never intersect, and inherits all
 * surface/ring/accent colors directly from the active Haus `UiTheme`.
 */
export function AudioWorkspaceStage3d({
  tab,
  devices,
  deviceProfiles,
  selectedDeviceIds,
  activeSessions,
  intercomEndpoints,
  activeIntercom,
  onToggleDevice,
}: AudioWorkspaceStage3dProps) {
  const ui = useHausUi();
  const palette = useMemo(() => deriveStagePalette(ui.theme), [ui.theme]);
  const reducedMotion = ui.viewport.reducedMotion;
  const intercomMode = tab === 'intercom';
  const selectedSet = useMemo(() => new Set(selectedDeviceIds), [selectedDeviceIds]);
  const playingDeviceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of activeSessions) {
      if (s.state === 'playing') {
        for (const id of s.destinationDeviceIds) ids.add(id);
      }
    }
    return ids;
  }, [activeSessions]);

  const slots = useMemo<readonly OverviewSpeakerSlot[]>(() => {
    if (intercomMode) {
      const activeDestSet = new Set(activeIntercom?.destinationIds ?? []);
      const source =
        intercomEndpoints.length > 0
          ? intercomEndpoints.map((ep) => ({
              id: ep.id,
              name: ep.name,
              form: inferDeviceSpeakerForm(
                ep.kind === 'camera' ? 'camera' : ep.kind === 'hub' ? 'hub' : 'speaker',
              ),
              active: Boolean(
                activeIntercom?.microphoneActive &&
                !activeIntercom.muted &&
                activeDestSet.has(ep.id),
              ),
              selected: activeDestSet.has(ep.id),
            }))
          : [
              {
                id: 'room-1',
                name: 'Living Room',
                form: 'monitor' as const,
                active: false,
                selected: false,
              },
              {
                id: 'room-2',
                name: 'Kitchen Hub',
                form: 'hub' as const,
                active: false,
                selected: false,
              },
              {
                id: 'room-3',
                name: 'Studio',
                form: 'pod' as const,
                active: false,
                selected: false,
              },
            ];
      return buildOverviewSpeakerSlots(source, true);
    }

    const speakers = devices.filter((d) => d.supportsSpeaker);
    const prioritized =
      selectedSet.size > 0
        ? speakers.filter((d) => selectedSet.has(d.id) || playingDeviceIds.has(d.id))
        : speakers;
    const displayList = prioritized.length > 0 ? prioritized : speakers;
    const source =
      displayList.length > 0
        ? displayList.map((dev) => ({
            id: dev.id,
            name: dev.name,
            form: inferDeviceSpeakerForm(dev.category, dev, deviceProfiles?.[dev.id]),
            active: playingDeviceIds.has(dev.id),
            selected: selectedSet.has(dev.id),
          }))
        : [
            {
              id: 'stage-l',
              name: 'Left Monitor',
              form: 'monitor' as const,
              active: false,
              selected: true,
            },
            {
              id: 'stage-r',
              name: 'Right Monitor',
              form: 'monitor' as const,
              active: false,
              selected: true,
            },
          ];
    return buildOverviewSpeakerSlots(source, false);
  }, [
    activeIntercom,
    deviceProfiles,
    devices,
    intercomEndpoints,
    intercomMode,
    playingDeviceIds,
    selectedSet,
  ]);

  const slotsKey = useMemo(
    () =>
      `${palette.signature}|${intercomMode ? 'ic' : 'au'}:${slots.map((s) => `${s.id}:${s.form}`).join(',')}`,
    [intercomMode, palette.signature, slots],
  );

  const primaryRouteId =
    activeIntercom?.callId ?? activeSessions.find((s) => s.state === 'playing')?.sessionId;
  const meterLevelRef = useRef(0);
  const [liveEnergy, setLiveEnergy] = useState(false);

  useEffect(() => {
    if (!primaryRouteId || reducedMotion) {
      meterLevelRef.current = 0;
      setLiveEnergy(Boolean(activeIntercom?.microphoneActive && !activeIntercom.muted));
      return;
    }
    const readLevel = () => {
      const m = getRouteMeter(primaryRouteId);
      if (!m || !m.active || m.channels.length === 0) {
        meterLevelRef.current = 0;
        setLiveEnergy(Boolean(activeIntercom?.microphoneActive && !activeIntercom.muted));
        return;
      }
      let peak = 0;
      for (const ch of m.channels) peak = Math.max(peak, ch.rms * 0.7 + ch.peak * 0.3);
      meterLevelRef.current = Math.min(1, peak);
      setLiveEnergy(true);
      handleRef.current?.invalidate();
    };
    readLevel();
    return subscribeRouteMeter(primaryRouteId, readLevel);
  }, [activeIntercom?.microphoneActive, activeIntercom?.muted, primaryRouteId, reducedMotion]);

  const voiceLevelRef = useRef(0);
  voiceLevelRef.current =
    activeIntercom?.microphoneActive && !activeIntercom.muted
      ? Math.max(0.18, Math.min(1, activeIntercom.voiceLevel))
      : 0;

  const handleRef = useRef<CanvasHandle | null>(null);
  const sceneCtxRef = useRef<ThreeSceneContext | null>(null);
  const builtRef = useRef<BuiltOverview | null>(null);
  const slotsRef = useRef(slots);
  slotsRef.current = slots;

  const syncVisualStates = useCallback(() => {
    const built = builtRef.current;
    if (!built) return;
    for (const slot of slotsRef.current) {
      const rig = built.speakers.get(slot.id);
      if (!rig) continue;
      rig.setVisualState({
        selected: slot.selected,
        active: slot.active,
        assigned: slot.selected || slot.active,
        accent:
          intercomMode && slot.active
            ? 'critical'
            : slot.active
              ? 'success'
              : slot.selected
                ? 'primary'
                : undefined,
      });
    }
    handleRef.current?.invalidate();
  }, [intercomMode]);

  const rebuildOverview = useCallback(
    (ctx: ThreeSceneContext) => {
      if (builtRef.current) {
        const old = builtRef.current;
        for (const rig of old.speakers.values()) {
          ctx.scene.remove(rig.group);
          rig.disposeInstance();
        }
        ctx.scene.remove(old.room.root);
        ctx.scene.remove(old.lights);
        old.room.dispose();
        old.pool.dispose();
        builtRef.current = null;
      }

      const lights = buildStudioLightingGroup(palette);
      ctx.scene.add(lights);

      const pool = new SpeakerAssetPool(palette);
      const currentSlots = slotsRef.current;
      const room = buildStudioRoom(palette, {
        variant: intercomMode ? 'intercom' : 'overview',
        intercomTargets: intercomMode ? currentSlots.map((s) => s.position) : undefined,
      });
      ctx.scene.add(room.root);

      const speakers = new Map<string, SpeakerRigHandle>();
      const hitMeshes: THREE.Object3D[] = [];
      for (const slot of currentSlots) {
        const rig = pool.createSpeaker(slot.id, slot.form, slot.position, room.listenerTarget);
        ctx.scene.add(rig.group);
        speakers.set(slot.id, rig);
        hitMeshes.push(rig.hitMesh);
      }

      builtRef.current = { lights, pool, room, speakers, hitMeshes };
      ctx.orbit?.setPreset(
        intercomMode
          ? { azimuth: 0.44, polar: 0.94, radius: 5.8, target: [0, 0.48, 0] }
          : { azimuth: 0.24, polar: 1.04, radius: 5.4, target: [0, 0.62, -0.35] },
        reducedMotion,
      );
      syncVisualStates();
    },
    [intercomMode, palette, reducedMotion, syncVisualStates],
  );

  const rebuildOverviewRef = useRef(rebuildOverview);
  rebuildOverviewRef.current = rebuildOverview;
  const overviewSig = `${palette.signature}|${intercomMode ? 'i' : 'o'}|${slotsKey}`;
  const overviewSigRef = useRef(overviewSig);
  overviewSigRef.current = overviewSig;
  const lastOverviewSigRef = useRef<string | null>(null);

  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx || lastOverviewSigRef.current === overviewSig) return;
    lastOverviewSigRef.current = overviewSig;
    rebuildOverviewRef.current(ctx);
  }, [overviewSig]);

  useEffect(() => {
    syncVisualStates();
  }, [slots, syncVisualStates]);

  const initialOrbit = useMemo(
    () => ({
      azimuth: 0.24,
      polar: 1.04,
      radius: 5.4,
      target: [0, 0.62, -0.35] as const,
      minRadius: 3.2,
      maxRadius: 9.0,
      damping: reducedMotion ? 100 : 10,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial orbit seed only
    [],
  );

  const handleSceneReady = useCallback((ctx: ThreeSceneContext) => {
    sceneCtxRef.current = ctx;
    lastOverviewSigRef.current = overviewSigRef.current;
    rebuildOverviewRef.current(ctx);
    return () => {
      if (builtRef.current) {
        for (const rig of builtRef.current.speakers.values()) rig.disposeInstance();
        builtRef.current.room.dispose();
        builtRef.current.pool.dispose();
        builtRef.current = null;
      }
      lastOverviewSigRef.current = null;
      sceneCtxRef.current = null;
    };
  }, []);

  const handleFrame = useCallback(
    (ctx: ThreeFrameContext) => {
      const built = builtRef.current;
      if (!built) return;
      const energy = Math.max(meterLevelRef.current, voiceLevelRef.current);
      const wavePhase = energy > 0.02 ? (ctx.timeSec * 1.45) % 1 : 0;
      for (const slot of slotsRef.current) {
        const rig = built.speakers.get(slot.id);
        if (!rig) continue;
        if ((slot.active || (intercomMode && slot.selected)) && energy > 0.02) {
          const pulse = energy * (0.65 + 0.35 * Math.abs(Math.sin(ctx.timeSec * 18)));
          rig.setAcousticExcursion(pulse, wavePhase);
        } else {
          rig.setAcousticExcursion(0, 0);
        }
      }
      if (built.room.voiceBeaconRing && built.room.voiceBeaconMat) {
        if (voiceLevelRef.current > 0.02) {
          const s = 1 + wavePhase * 1.65;
          built.room.voiceBeaconRing.scale.setScalar(s);
          built.room.voiceBeaconMat.opacity = (1 - wavePhase) * 0.78;
        } else {
          built.room.voiceBeaconRing.scale.setScalar(1);
          built.room.voiceBeaconMat.opacity = 0.22;
        }
      }
    },
    [intercomMode],
  );

  const handleTap = useCallback(
    (tap: ThreeTapEvent) => {
      if (intercomMode || !onToggleDevice) return;
      const built = builtRef.current;
      if (!built) return;
      const hits = tap.raycaster.intersectObjects(built.hitMeshes, false);
      const picked = hits[0]?.object.userData.pickId;
      if (typeof picked === 'string' && devices.some((d) => d.id === picked)) {
        onToggleDevice(picked);
      }
    },
    [devices, intercomMode, onToggleDevice],
  );

  const activeCount = slots.filter((s) => s.active || s.selected).length;

  return (
    <Box
      id="audio-workspace-3d-stage"
      role="region"
      ariaLabel={
        intercomMode ? '3D Intercom acoustic room map' : '3D Audio speakers acoustic stage'
      }
      style={{
        layout: {
          position: 'relative',
          width: pct(100),
          height: px(220),
          overflow: 'hidden',
        },
        material: new SolidMaterial(colorToken('surfaceSecondary')),
        border: { width: 1, color: colorToken('borderSubtle') },
        corners: corners(18),
      }}
    >
      <ThreeCanvas
        id="audio-workspace-3d-canvas"
        ariaLabel="3D audio speaker stage"
        handleRef={handleRef}
        fov={37}
        clearColor={palette.clearColor}
        clearAlpha={1}
        dpr={[1, 2]}
        maxBackingPixels={1_100_000}
        frameloop={liveEnergy && !reducedMotion ? 'always' : 'demand'}
        maxFps={45}
        orbit={initialOrbit}
        onSceneReady={handleSceneReady}
        onFrame={handleFrame}
        onTap={handleTap}
      />

      <Box
        ariaHidden
        style={{
          layout: {
            position: 'absolute',
            inset: { left: px(12), top: px(10) },
            padding: insets(4, 10),
          },
          pointerEvents: 'none',
          material: new SolidMaterial(colorToken('surfaceElevated', 0.88)),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(10),
        }}
      >
        <Text size={10.5} weight={600}>
          {intercomMode
            ? `Intercom Stage · ${slots.length} endpoints${voiceLevelRef.current > 0 ? ' · Live' : ''}`
            : `Acoustic Stage · ${activeCount > 0 ? `${activeCount} active` : `${slots.length} speakers`}`}
        </Text>
      </Box>

      <Row
        justify="between"
        align="center"
        style={{
          layout: {
            position: 'absolute',
            inset: { left: px(12), right: px(12), bottom: px(8) },
          },
          pointerEvents: 'none',
        }}
      >
        <Text size={10} tone="muted">
          {intercomMode
            ? 'Room endpoints linked to Intercom hub'
            : 'Tap any speaker to toggle · Drag to orbit'}
        </Text>
        <Text size={10} tone="muted">
          Three.js WebGL2
        </Text>
      </Row>
    </Box>
  );
}

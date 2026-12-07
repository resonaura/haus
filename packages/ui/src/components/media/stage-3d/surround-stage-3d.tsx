/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  resolveDeviceChannelCapability,
  type DeviceAudioProfile,
  type PhysicalMediaDevice,
  type SpeakerRole,
} from '@haus/core/media';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  ThreeCanvas,
  type CanvasHandle,
  type OrbitRig,
  type ThreeFrameContext,
  type ThreeSceneContext,
  type ThreeTapEvent,
} from '../../../canvas/index.js';
import { colorToken, corners, insets, pct, px, rgba } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { Box, Pressable, Row, Text } from '../../../primitives/index.js';
import { useHausUi } from '../../../primitives/context.js';
import { getRouteMeter, subscribeRouteMeter } from '../meter-bar.js';
import {
  getStageCameraPreset,
  hasOverheadRoles,
  isStereoPairRoles,
  resolveRolePlacement3d,
  resolveSpeakerFormForRole,
  type StageCameraPresetId,
} from './layout.js';
import {
  buildStudioLightingGroup,
  buildStudioRoom,
  type StudioRoomElements,
} from './room-scene.js';
import { SpeakerAssetPool, type SpeakerRigHandle } from './speaker-mesh.js';
import { deriveStagePalette } from './theme-palette.js';

export interface SurroundStage3dProps {
  readonly activeRoles: readonly SpeakerRole[];
  readonly speakerDevices: readonly PhysicalMediaDevice[];
  readonly deviceProfiles?: Readonly<Record<string, DeviceAudioProfile>>;
  readonly selectedRole: SpeakerRole;
  readonly roleAssignments: Readonly<Record<string, string>>;
  readonly activeRouteId?: string;
  readonly pulseRole?: SpeakerRole | null;
  readonly pulseToken?: number;
  readonly heightPx?: number;
  readonly onSelectRole: (role: SpeakerRole) => void;
  readonly onTestSpeaker?: (deviceId: string, role: SpeakerRole) => void;
}

interface BuiltStage {
  readonly lights: THREE.Group;
  readonly pool: SpeakerAssetPool;
  readonly room: StudioRoomElements;
  readonly speakers: Map<SpeakerRole, SpeakerRigHandle>;
  readonly hitMeshes: THREE.Object3D[];
}

const PRESET_LABELS: ReadonlyArray<{ readonly id: StageCameraPresetId; readonly label: string }> = [
  { id: 'perspective', label: '3D' },
  { id: 'top', label: 'Top' },
  { id: 'front', label: 'Front' },
];

/**
 * Interactive Three.js 3D spatial room for Stereo Pair and 2.1–7.1.4 Surround layouts.
 * Automatically derives every color from the active Haus `UiTheme` (Dark, Light, Warm Stone,
 * Ocean, Graphite, or custom themes) and renders realistic speaker silhouettes matching the
 * user's actual assigned hardware (smart mono pods, bookshelf monitors, towers, soundbars, subs).
 */
export function SurroundStage3d({
  activeRoles,
  speakerDevices,
  deviceProfiles,
  selectedRole,
  roleAssignments,
  activeRouteId,
  pulseRole,
  pulseToken = 0,
  heightPx = 290,
  onSelectRole,
  onTestSpeaker,
}: SurroundStage3dProps) {
  const ui = useHausUi();
  const palette = useMemo(() => deriveStagePalette(ui.theme), [ui.theme]);
  const reducedMotion = ui.viewport.reducedMotion;
  const stereoPair = isStereoPairRoles(activeRoles);
  const overhead = hasOverheadRoles(activeRoles);

  const [cameraPreset, setCameraPreset] = useState<StageCameraPresetId>('perspective');
  const [pulseActive, setPulseActive] = useState(false);
  const [liveMeterActive, setLiveMeterActive] = useState(false);

  const handleRef = useRef<CanvasHandle | null>(null);
  const sceneCtxRef = useRef<ThreeSceneContext | null>(null);
  const builtRef = useRef<BuiltStage | null>(null);
  const pulseEndMsRef = useRef(0);
  const pulseRoleRef = useRef<SpeakerRole | null>(null);
  const meterLevelRef = useRef(0);

  const deviceById = useMemo(() => new Map(speakerDevices.map((d) => [d.id, d])), [speakerDevices]);

  // Signature changes whenever roles, assigned device silhouettes, or theme colors change.
  const stageSignature = useMemo(() => {
    const roleSpecs = activeRoles.map((role) => {
      const assignedId = roleAssignments[role];
      const dev = assignedId ? deviceById.get(assignedId) : undefined;
      const prof = assignedId ? deviceProfiles?.[assignedId] : undefined;
      const resolved = resolveSpeakerFormForRole(role, stereoPair, dev, prof);
      return `${role}:${resolved.form}`;
    });
    return `${palette.signature}|${stereoPair ? '2' : 's'}|${roleSpecs.join(',')}`;
  }, [activeRoles, deviceById, deviceProfiles, palette.signature, roleAssignments, stereoPair]);
  const stageSignatureRef = useRef(stageSignature);
  stageSignatureRef.current = stageSignature;

  // Subscribe to real Hub audio meter telemetry when previewing an active playing group.
  useEffect(() => {
    if (!activeRouteId || reducedMotion) {
      meterLevelRef.current = 0;
      setLiveMeterActive(false);
      return;
    }
    const readMeter = () => {
      const m = getRouteMeter(activeRouteId);
      if (!m || !m.active || m.channels.length === 0) {
        meterLevelRef.current = 0;
        setLiveMeterActive(false);
        return;
      }
      let peak = 0;
      for (const ch of m.channels) peak = Math.max(peak, ch.rms * 0.72 + ch.peak * 0.28);
      meterLevelRef.current = Math.min(1, peak);
      setLiveMeterActive(peak > 0.02);
      handleRef.current?.invalidate();
    };
    readMeter();
    return subscribeRouteMeter(activeRouteId, readMeter);
  }, [activeRouteId, reducedMotion]);

  const syncSpeakerStates = useCallback(() => {
    const built = builtRef.current;
    if (!built) return;
    for (const [role, rig] of built.speakers) {
      const assigned = Boolean(roleAssignments[role]);
      const selected = role === selectedRole;
      rig.setVisualState({
        selected,
        active: assigned,
        assigned,
      });
    }
    handleRef.current?.invalidate();
  }, [roleAssignments, selectedRole]);

  const rebuildStage = useCallback(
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
      const stereoPositions:
        | readonly [readonly [number, number, number], readonly [number, number, number]]
        | undefined = stereoPair
        ? [resolveRolePlacement3d('FL', true).position, resolveRolePlacement3d('FR', true).position]
        : undefined;
      const room = buildStudioRoom(palette, {
        variant: stereoPair ? 'stereo' : 'surround',
        stereoPositions,
      });
      ctx.scene.add(room.root);

      const speakers = new Map<SpeakerRole, SpeakerRigHandle>();
      const hitMeshes: THREE.Object3D[] = [];
      for (const role of activeRoles) {
        const assignedId = roleAssignments[role];
        const dev = assignedId ? deviceById.get(assignedId) : undefined;
        const prof = assignedId ? deviceProfiles?.[assignedId] : undefined;
        const resolved = resolveSpeakerFormForRole(role, stereoPair, dev, prof);
        const rig = pool.createSpeaker(role, resolved.form, resolved.position, room.listenerTarget);
        ctx.scene.add(rig.group);
        speakers.set(role, rig);
        hitMeshes.push(rig.hitMesh);
      }

      builtRef.current = { lights, pool, room, speakers, hitMeshes };
      syncSpeakerStates();
    },
    [
      activeRoles,
      deviceById,
      deviceProfiles,
      palette,
      roleAssignments,
      stereoPair,
      syncSpeakerStates,
    ],
  );

  const rebuildStageRef = useRef(rebuildStage);
  rebuildStageRef.current = rebuildStage;
  const lastBuiltSigRef = useRef<string | null>(null);

  useEffect(() => {
    const ctx = sceneCtxRef.current;
    if (!ctx || lastBuiltSigRef.current === stageSignature) return;
    lastBuiltSigRef.current = stageSignature;
    rebuildStageRef.current(ctx);
  }, [stageSignature]);

  useEffect(() => {
    syncSpeakerStates();
  }, [syncSpeakerStates]);

  useEffect(() => {
    const orbit: OrbitRig | null | undefined = sceneCtxRef.current?.orbit;
    if (!orbit) return;
    orbit.setPreset(getStageCameraPreset(cameraPreset, stereoPair, overhead), reducedMotion);
    handleRef.current?.invalidate();
  }, [cameraPreset, overhead, reducedMotion, stereoPair]);

  useEffect(() => {
    if (!pulseRole || pulseToken <= 0 || reducedMotion) return;
    pulseRoleRef.current = pulseRole;
    pulseEndMsRef.current = performance.now() + 1450;
    setPulseActive(true);
    handleRef.current?.invalidate();
  }, [pulseRole, pulseToken, reducedMotion]);

  const initialOrbit = useMemo(
    () => ({
      ...getStageCameraPreset('perspective', stereoPair, overhead),
      minRadius: 3.1,
      maxRadius: 9.8,
      damping: reducedMotion ? 100 : 10,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial orbit seed only
    [],
  );

  const handleSceneReady = useCallback((ctx: ThreeSceneContext) => {
    sceneCtxRef.current = ctx;
    lastBuiltSigRef.current = stageSignatureRef.current;
    rebuildStageRef.current(ctx);
    return () => {
      if (builtRef.current) {
        for (const rig of builtRef.current.speakers.values()) rig.disposeInstance();
        builtRef.current.room.dispose();
        builtRef.current.pool.dispose();
        builtRef.current = null;
      }
      lastBuiltSigRef.current = null;
      sceneCtxRef.current = null;
    };
  }, []);

  const handleFrame = useCallback(
    (ctx: ThreeFrameContext) => {
      const built = builtRef.current;
      if (!built) return;
      const now = performance.now();
      const activePulseRole = pulseRoleRef.current;
      if (activePulseRole && now < pulseEndMsRef.current) {
        const remaining = (pulseEndMsRef.current - now) / 1450;
        const phase = ((1 - remaining) * 3.2) % 1;
        const excursion = Math.abs(Math.sin(ctx.timeSec * 28)) * remaining;
        for (const [role, rig] of built.speakers) {
          if (role === activePulseRole) {
            rig.setAcousticExcursion(excursion, phase);
          } else {
            rig.setAcousticExcursion(0, 0);
          }
        }
        ctx.invalidate();
      } else if (activePulseRole) {
        for (const rig of built.speakers.values()) rig.setAcousticExcursion(0, 0);
        pulseRoleRef.current = null;
        setPulseActive(false);
      } else if (meterLevelRef.current > 0.02) {
        const phase = (ctx.timeSec * 1.45) % 1;
        const pulse = meterLevelRef.current * (0.65 + 0.35 * Math.abs(Math.sin(ctx.timeSec * 18)));
        for (const [role, rig] of built.speakers) {
          if (roleAssignments[role]) rig.setAcousticExcursion(pulse, phase);
          else rig.setAcousticExcursion(0, 0);
        }
      }
    },
    [roleAssignments],
  );

  const handleTap = useCallback(
    (tap: ThreeTapEvent) => {
      const built = builtRef.current;
      if (!built) return;
      const hits = tap.raycaster.intersectObjects(built.hitMeshes, false);
      const picked = hits[0]?.object.userData.pickId;
      if (typeof picked === 'string') {
        onSelectRole(picked as SpeakerRole);
      }
    },
    [onSelectRole],
  );

  const triggerLocalTest = useCallback(
    (deviceId: string, role: SpeakerRole) => {
      if (!reducedMotion) {
        pulseRoleRef.current = role;
        pulseEndMsRef.current = performance.now() + 1450;
        setPulseActive(true);
        handleRef.current?.invalidate();
      }
      onTestSpeaker?.(deviceId, role);
    },
    [onTestSpeaker, reducedMotion],
  );

  const assignedCount = activeRoles.filter((r) => Boolean(roleAssignments[r])).length;
  const selectedDeviceId = roleAssignments[selectedRole];
  const selectedDevice = selectedDeviceId ? deviceById.get(selectedDeviceId) : undefined;
  const selectedCapability = selectedDevice
    ? resolveDeviceChannelCapability(selectedDevice, deviceProfiles?.[selectedDevice.id])
    : undefined;
  const modeTag =
    selectedCapability?.effectiveMode === 'mono'
      ? ' · Mono'
      : selectedCapability?.effectiveMode === 'multichannel'
        ? ` · ${selectedCapability.effectiveChannels} ch`
        : selectedCapability
          ? ' · Stereo'
          : '';

  return (
    <Box
      id="surround-stage-3d"
      role="group"
      ariaLabel={`Interactive 3D ${stereoPair ? 'Stereo Pair' : 'Surround'} speaker stage`}
      style={{
        layout: {
          position: 'relative',
          width: pct(100),
          height: px(heightPx),
          overflow: 'hidden',
        },
        material: new SolidMaterial(colorToken('surfaceSecondary')),
        border: { width: 1, color: colorToken('borderSubtle') },
        corners: corners(18),
      }}
    >
      <ThreeCanvas
        id="surround-stage-3d-canvas"
        ariaLabel="3D spatial speaker placement canvas"
        handleRef={handleRef}
        fov={37}
        clearColor={palette.clearColor}
        clearAlpha={1}
        dpr={[1, 2]}
        maxBackingPixels={1_250_000}
        frameloop={pulseActive || liveMeterActive ? 'always' : 'demand'}
        maxFps={60}
        orbit={initialOrbit}
        onSceneReady={handleSceneReady}
        onFrame={handleFrame}
        onTap={handleTap}
      />

      {/* Top-left spatial mode readout (theme-matched surface pill) */}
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
          {`${stereoPair ? 'Stereo Pair' : `Surround (${activeRoles.length} ch)`} · ${assignedCount}/${activeRoles.length} assigned`}
        </Text>
      </Box>

      {/* Top-right camera preset buttons */}
      <Row
        gapPx={4}
        style={{
          layout: {
            position: 'absolute',
            inset: { right: px(10), top: px(10) },
            padding: insets(3),
          },
          material: new SolidMaterial(colorToken('surfaceElevated', 0.88)),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(10),
        }}
      >
        {PRESET_LABELS.map((item) => {
          const active = cameraPreset === item.id;
          return (
            <Pressable
              key={item.id}
              id={`stage-3d-cam-${item.id}`}
              ariaLabel={`${item.label} camera view`}
              ariaPressed={active}
              onActivate={() => setCameraPreset(item.id)}
              style={{
                layout: { padding: insets(3, 8) },
                corners: corners(7),
                material: new SolidMaterial(
                  active ? colorToken('selectionHighlight') : rgba(0, 0, 0, 0),
                ),
              }}
            >
              <Text size={10} weight={600} tone={active ? 'primary' : 'muted'}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </Row>

      {/* Bottom bar showing selected speaker, Mono/Stereo tag, & instant sound check */}
      <Row
        justify="between"
        align="center"
        gapPx={8}
        style={{
          layout: {
            position: 'absolute',
            inset: { left: px(12), right: px(12), bottom: px(10) },
          },
        }}
      >
        <Box
          style={{
            layout: { padding: insets(4, 9) },
            pointerEvents: 'none',
            material: new SolidMaterial(colorToken('surfaceElevated', 0.84)),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(9),
          }}
        >
          <Text size={10.5} tone="muted">
            {`${selectedRole}: ${selectedDevice ? `${selectedDevice.name}${modeTag}` : 'Tap speaker or choose below'}`}
          </Text>
        </Box>

        <Row align="center" gapPx={6}>
          {selectedDeviceId && onTestSpeaker && (
            <Pressable
              id={`stage-3d-quick-test-${selectedRole}`}
              ariaLabel={`Test sound on ${selectedDevice?.name ?? selectedRole}`}
              onActivate={() => triggerLocalTest(selectedDeviceId, selectedRole)}
              style={{
                layout: { padding: insets(4, 10) },
                material: new SolidMaterial(colorToken('surfaceElevated', 0.92)),
                border: { width: 1, color: colorToken('border') },
                corners: corners(9),
              }}
            >
              <Text size={10.5} weight={600}>
                {`Test ${selectedRole}`}
              </Text>
            </Pressable>
          )}
          <Box style={{ pointerEvents: 'none' }}>
            <Text size={10} tone="muted">
              Drag to orbit · Scroll to zoom
            </Text>
          </Box>
        </Row>
      </Row>
    </Box>
  );
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import * as THREE from 'three';
import {
  Canvas,
  computeCanvasSize,
  OrbitRig,
  presentCanvas,
  resolveCanvasDpr,
  ThreeCanvas,
  type UniversalCanvasElement,
} from '../../src/canvas/index.js';
import {
  AudioWorkspaceStage3d,
  buildOverviewSpeakerSlots,
  deriveStagePalette,
  getStageCameraPreset,
  hasOverheadRoles,
  isStereoPairRoles,
  SpeakerAssetPool,
  SurroundStage3d,
  SurroundStageEditor,
  UniversalMediaWorkspace,
} from '../../src/components/index.js';
import { Theme } from '../../src/ir/theme.js';
import { ReactNativeCanvas2dElement } from '../../src/native/canvas/canvas-2d.js';
import type { ExpoGlContextLike } from '../../src/native/canvas/expo-gl.js';
import { ReactNativeWebGLCanvas } from '../../src/native/canvas/webgl-canvas.js';
import { HausUiProvider } from '../../src/primitives/index.js';
import { NativeIrHostAdapter } from '../../src/renderers/native-host.js';

describe('@haus/ui Universal Canvas & ThreeCanvas', () => {
  it('computes responsive DPR backing dimensions and respects maxBackingPixels budget', () => {
    expect(resolveCanvasDpr(undefined, 3)).toBe(2);
    expect(resolveCanvasDpr([1, 1.5], 2)).toBe(1.5);
    expect(resolveCanvasDpr(1.25, 3)).toBe(1.25);

    const normal = computeCanvasSize(400, 200, 2, 1_600_000);
    expect(normal).toEqual({
      width: 400,
      height: 200,
      pixelWidth: 800,
      pixelHeight: 400,
      dpr: 2,
    });

    const capped = computeCanvasSize(2000, 1000, 2, 1_000_000);
    expect(capped.pixelWidth * capped.pixelHeight).toBeLessThanOrEqual(1_005_000);
    expect(capped.width).toBe(2000);
    expect(capped.height).toBe(1000);
  });

  it('presentCanvas invokes present() or flush() cleanly across backends', () => {
    const presentSpy = vi.fn();
    const flushSpy = vi.fn();
    presentCanvas({ width: 10, height: 10, getContext: () => null, present: presentSpy });
    expect(presentSpy).toHaveBeenCalledTimes(1);

    presentCanvas({ width: 10, height: 10, getContext: () => null, flush: flushSpy });
    expect(flushSpy).toHaveBeenCalledTimes(1);
    expect(() => presentCanvas(null)).not.toThrow();
  });

  it('renders <Canvas> and <ThreeCanvas> cleanly in SSR DOM and NativeIrHostAdapter', () => {
    const domHtml = renderToStaticMarkup(
      <Canvas id="test-canvas-2d" context="2d" width={320} height={180} ariaLabel="2D plot" />,
    );
    expect(domHtml).toContain('data-haus-kind="canvas"');
    expect(domHtml).toContain('id="test-canvas-2d"');

    const threeHtml = renderToStaticMarkup(
      <ThreeCanvas id="test-three-scene" width={400} height={240} ariaLabel="3D speakers" />,
    );
    expect(threeHtml).toContain('data-haus-kind="canvas"');
    expect(threeHtml).toContain('id="test-three-scene"');

    const irHost = new NativeIrHostAdapter();
    renderToStaticMarkup(
      <HausUiProvider host={irHost}>
        <ThreeCanvas id="ir-three" width={300} height={200} />
      </HausUiProvider>,
    );
    const records = irHost.takeRecords();
    const canvasRec = records.find((r) => r.props.id === 'ir-three');
    expect(canvasRec?.props.surface).toBe('canvas');
  });

  it('OrbitRig orbits on drag, zooms on wheel, settles damping, and disambiguates tap vs drag', () => {
    const rig = new OrbitRig({
      azimuth: 0,
      polar: 1.0,
      radius: 6,
      minRadius: 3,
      maxRadius: 10,
      damping: 12,
    });
    const camera = new THREE.PerspectiveCamera(40, 1.5, 0.1, 100);
    rig.applyToCamera(camera);
    const startX = camera.position.x;

    // Small movement (< threshold) counts as tap with accurate NDC.
    rig.onPointerDown(200, 100);
    rig.onPointerMove(202, 101);
    const tap = rig.onPointerUp(202, 101, 400, 200);
    expect(tap.isTap).toBe(true);
    expect(tap.wasDragging).toBe(false);
    expect(tap.ndcX).toBeCloseTo(0.01, 2);
    expect(tap.ndcY).toBeCloseTo(-0.01, 2);

    // Larger movement rotates orbit and moves camera smoothly.
    rig.onPointerDown(100, 100);
    expect(rig.onPointerMove(220, 130)).toBe(true);
    const drag = rig.onPointerUp(220, 130, 400, 200);
    expect(drag.wasDragging).toBe(true);
    expect(drag.isTap).toBe(false);

    const stillMoving = rig.update(camera, 0.016);
    expect(stillMoving).toBe(true);
    expect(camera.position.x).not.toBeCloseTo(startX, 2);

    // Wheel zoom updates radius within clamp bounds.
    expect(rig.onWheel(-120, 0)).toBe(true);
    for (let i = 0; i < 120; i++) rig.update(camera, 0.05);
    expect(rig.update(camera, 0.05)).toBe(false);
    expect(camera.position.length()).toBeLessThan(6);
  });
});

describe('React Native Canvas adapters (expo-gl WebGL2 + SvgXml 2D)', () => {
  it('wraps ExpoWebGLRenderingContext cleanly for Three.js and calls endFrameEXP on present()', () => {
    const endFrameEXP = vi.fn();
    const flush = vi.fn();
    const pixelStorei = vi.fn();
    const mockGl: ExpoGlContextLike = {
      drawingBufferWidth: 640,
      drawingBufferHeight: 360,
      flush,
      endFrameEXP,
      pixelStorei,
      getShaderPrecisionFormat: () => null,
    };

    const rnCanvas: UniversalCanvasElement = new ReactNativeWebGLCanvas(mockGl, 320, 180);
    expect(rnCanvas.width).toBe(640);
    expect(rnCanvas.height).toBe(360);
    expect(rnCanvas.clientWidth).toBe(320);
    expect(rnCanvas.clientHeight).toBe(180);

    const gl = rnCanvas.getContext('webgl2') as ExpoGlContextLike & { canvas: unknown };
    expect(gl).not.toBeNull();
    expect(gl.canvas).toBe(rnCanvas);
    // Swallows UNPACK_FLIP_Y_WEBGL (0x9240) safely without forwarding to expo-gl.
    gl.pixelStorei?.(0x9240, true);
    expect(pixelStorei).not.toHaveBeenCalled();
    // Forwards standard PACK_ALIGNMENT (0x0d05).
    gl.pixelStorei?.(0x0d05, 4);
    expect(pixelStorei).toHaveBeenCalledWith(0x0d05, 4);
    // Guarantees non-null shader precision format for Three.js.
    expect(gl.getShaderPrecisionFormat?.(0x8b31, 0x8df2)?.precision).toBe(23);

    rnCanvas.present?.();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(endFrameEXP).toHaveBeenCalledTimes(1);
    rnCanvas.dispose?.();
  });

  it('renders React Native Canvas 2D primitives, gradients, paths, and text to SVG markup', () => {
    let lastSvg = '';
    const canvas2d = new ReactNativeCanvas2dElement(400, 200, (xml) => {
      lastSvg = xml;
    });
    const ctx = canvas2d.getContext('2d');
    expect(ctx).not.toBeNull();
    const grad = ctx!.createLinearGradient(0, 0, 400, 200);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(1, '#38bdf8');
    ctx!.fillStyle = grad;
    ctx!.fillRect(0, 0, 400, 200);
    ctx!.beginPath();
    ctx!.arc(120, 90, 32, 0, Math.PI * 2);
    ctx!.strokeStyle = '#30d158';
    ctx!.lineWidth = 3;
    ctx!.stroke();
    ctx!.fillStyle = '#ffffff';
    ctx!.font = '600 18px sans-serif';
    ctx!.fillText('Haus Audio', 24, 36);
    canvas2d.flush();

    expect(lastSvg).toContain('<svg ');
    expect(lastSvg).toContain('<linearGradient');
    expect(lastSvg).toContain('<rect ');
    expect(lastSvg).toContain('<path ');
    expect(lastSvg).toContain('Haus Audio');
    canvas2d.dispose();
  });
});

describe('3D Audio & Intercom / Surround & Stereo Pair speaker stages', () => {
  it('derives theme-matched 3D palettes for dark, light, and warm themes and builds low-poly procedural speaker geometries', () => {
    const darkPalette = deriveStagePalette(Theme.haus.resolve('dark'));
    const lightPalette = deriveStagePalette(Theme.haus.resolve('light'));
    const warmPalette = deriveStagePalette(Theme.preset('warm').resolve('dark'));

    expect(darkPalette.isDark).toBe(true);
    expect(lightPalette.isDark).toBe(false);
    // Light theme background must be much brighter than dark theme; neutral dark has no navy cast
    expect(lightPalette.clearColor).toBeGreaterThan(0xd0d0d0);
    expect(darkPalette.clearColor).toBeLessThan(0x303030);
    const r = (darkPalette.clearColor >> 16) & 0xff;
    const b = darkPalette.clearColor & 0xff;
    expect(Math.abs(r - b)).toBeLessThanOrEqual(4);
    expect(warmPalette.signature).not.toBe(darkPalette.signature);

    const pool = new SpeakerAssetPool(darkPalette);
    const aim = new THREE.Vector3(0, 0.8, 0);
    const forms = [
      'monitor',
      'pod',
      'center',
      'subwoofer',
      'height',
      'soundbar',
      'tower',
      'hub',
    ] as const;
    const rigs = forms.map((form, i) =>
      pool.createSpeaker(`sp-${i}`, form, [i - 3, form === 'height' ? 2.3 : 0.9, -1.5], aim),
    );
    for (const rig of rigs) {
      rig.setVisualState({ selected: true, active: true, assigned: true });
      rig.setAcousticExcursion(0.7, 0.4);
      expect(rig.hitMesh.userData.pickId).toBe(rig.id);
      rig.disposeInstance();
    }
    pool.dispose();
  });

  it('classifies Stereo Pair vs Surround layouts and computes balanced overview speaker slots', () => {
    expect(isStereoPairRoles(['FL', 'FR'])).toBe(true);
    expect(isStereoPairRoles(['FL', 'FR', 'LFE'])).toBe(false);
    expect(hasOverheadRoles(['FL', 'FR', 'LFE', 'TFL', 'TFR'])).toBe(true);

    const stereoPreset = getStageCameraPreset('perspective', true, false);
    const atmosPreset = getStageCameraPreset('perspective', false, true);
    expect(stereoPreset.radius).toBeLessThan(atmosPreset.radius);

    const arc = buildOverviewSpeakerSlots(
      [
        { id: 'a', name: 'Left', form: 'monitor', active: true, selected: true },
        { id: 'b', name: 'TV', form: 'soundbar', active: false, selected: false },
        { id: 'c', name: 'Right', form: 'monitor', active: true, selected: true },
      ],
      false,
    );
    expect(arc).toHaveLength(3);
    expect(arc[0]!.position[0]).toBeLessThan(0);
    expect(arc[2]!.position[0]).toBeGreaterThan(0);

    const ring = buildOverviewSpeakerSlots(
      [
        { id: 'h1', name: 'Kitchen', form: 'hub', active: true, selected: true },
        { id: 'h2', name: 'Porch', form: 'hub', active: false, selected: false },
      ],
      true,
    );
    expect(ring).toHaveLength(2);
  });

  it('renders SurroundStage3d, SurroundStageEditor, and scopes 3D strictly to Stereo Pair / Surround setups', () => {
    const stereoHtml = renderToStaticMarkup(
      <SurroundStage3d
        activeRoles={['FL', 'FR']}
        speakerDevices={[]}
        selectedRole="FL"
        roleAssignments={{}}
        onSelectRole={() => undefined}
      />,
    );
    expect(stereoHtml).toContain('Stereo Pair');
    expect(stereoHtml).toContain('surround-stage-3d-canvas');

    const editorHtml = renderToStaticMarkup(
      <SurroundStageEditor
        activeRoles={['FL', 'FC', 'FR', 'LFE', 'SL', 'SR']}
        speakerDevices={[]}
        selectedRole="FL"
        roleAssignments={{}}
        onSelectRole={() => undefined}
        onAssignSpeaker={() => undefined}
      />,
    );
    expect(editorHtml).toContain('Surround (6 ch)');
    expect(editorHtml).toContain('stage-role-FL');
    expect(editorHtml).toContain('stage-role-LFE');

    const heroHtml = renderToStaticMarkup(
      <AudioWorkspaceStage3d
        tab="intercom"
        devices={[]}
        selectedDeviceIds={[]}
        activeSessions={[]}
        intercomEndpoints={[]}
      />,
    );
    expect(heroHtml).toContain('Intercom Stage');
    expect(heroHtml).toContain('audio-workspace-3d-canvas');

    // No spatial group selected -> workspace must NOT dump a crowded 3D scene onto Now Playing
    const cleanWorkspaceHtml = renderToStaticMarkup(
      <UniversalMediaWorkspace
        initialTab="now-playing"
        nowPlayingSessions={[]}
        devices={[]}
        savedGroups={[]}
        selectedDeviceIds={[]}
        intercomEndpoints={[]}
        onToggleDevice={() => undefined}
        onSelectGroup={() => undefined}
        onSaveGroup={() => undefined}
        onStartIntercom={() => undefined}
      />,
    );
    expect(cleanWorkspaceHtml).not.toContain('audio-workspace-3d-stage');
    expect(cleanWorkspaceHtml).not.toContain('surround-stage-3d-canvas');

    // Saved Surround group actively selected -> setup-aware 3D stage renders cleanly
    const spatialWorkspaceHtml = renderToStaticMarkup(
      <UniversalMediaWorkspace
        initialTab="destinations"
        nowPlayingSessions={[]}
        devices={[]}
        savedGroups={[
          {
            id: 'grp-40',
            name: 'Dual-DAC 4.0',
            mode: 'surround',
            layout: '4.0',
            members: [
              {
                physicalDeviceId: 'dac-front',
                assignedRoles: ['FL', 'FR'],
                gainTrimDb: 0,
                delayOffsetMs: 12,
              },
              {
                physicalDeviceId: 'dac-rear',
                assignedRoles: ['SL', 'SR'],
                gainTrimDb: 0,
                delayOffsetMs: 0,
              },
            ],
            createdAt: 1000,
            updatedAt: 1000,
          },
        ]}
        selectedGroupId="grp-40"
        selectedDeviceIds={['dac-front', 'dac-rear']}
        intercomEndpoints={[]}
        onToggleDevice={() => undefined}
        onSelectGroup={() => undefined}
        onSaveGroup={() => undefined}
        onStartIntercom={() => undefined}
      />,
    );
    expect(spatialWorkspaceHtml).toContain('surround-stage-3d-canvas');

    // Offline devices MUST be hidden unless already selected
    const offlineFilteredHtml = renderToStaticMarkup(
      <UniversalMediaWorkspace
        initialTab="destinations"
        nowPlayingSessions={[]}
        devices={[
          {
            id: 'dev-online',
            scope: 'home-existing',
            name: 'Living Monitor',
            roomName: 'Living Room',
            category: 'speaker',
            entityIds: [],
            endpoints: [],
            evidence: [],
            conflicts: [],
            available: true,
            supportsMicrophone: false,
            supportsSpeaker: true,
            supportsVideo: false,
          },
          {
            id: 'dev-off-hidden',
            scope: 'home-existing',
            name: 'Offline iPad',
            roomName: 'Home',
            category: 'speaker',
            entityIds: [],
            endpoints: [],
            evidence: [],
            conflicts: [],
            available: false,
            supportsMicrophone: false,
            supportsSpeaker: true,
            supportsVideo: false,
          },
          {
            id: 'dev-off-selected',
            scope: 'home-existing',
            name: 'Offline Patio Selected',
            roomName: 'Patio',
            category: 'speaker',
            entityIds: [],
            endpoints: [],
            evidence: [],
            conflicts: [],
            available: false,
            supportsMicrophone: false,
            supportsSpeaker: true,
            supportsVideo: false,
          },
        ]}
        savedGroups={[]}
        selectedDeviceIds={['dev-off-selected']}
        intercomEndpoints={[]}
        onToggleDevice={() => undefined}
        onSelectGroup={() => undefined}
        onSaveGroup={() => undefined}
        onStartIntercom={() => undefined}
      />,
    );
    expect(offlineFilteredHtml).toContain('Living Monitor');
    expect(offlineFilteredHtml).toContain('Offline Patio Selected');
    expect(offlineFilteredHtml).not.toContain('Offline iPad');
  });
});

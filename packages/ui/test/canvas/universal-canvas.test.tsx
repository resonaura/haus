/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import * as THREE from 'three';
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
import { Theme } from '@kgx/ir';

describe('3D Audio & Intercom / Surround & Stereo Pair speaker stages', () => {
  it('derives theme-matched 3D palettes for dark, light, and warm themes and builds low-poly procedural speaker geometries', () => {
    const darkPalette = deriveStagePalette(Theme.default.resolve('dark'));
    const lightPalette = deriveStagePalette(Theme.default.resolve('light'));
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

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { resolveNamedScenePalette } from '@haus/core/transport';
import {
  ANSI_TERMINAL_SWATCHES,
  AutomationTile,
  ButtonRemoteModalPanel,
  ClimateModalPanel,
  CoverModalPanel,
  FanModalPanel,
  HAUS_ASCII_LOGO_LINES,
  HausComponentStoryboard,
  isStoryboardToggleShortcut,
  LightModalPanel,
  LockModalPanel,
  MediaModalPanel,
  RoomsManagerView,
  SceneCard,
  SceneCardCollection,
  SensorValueModalPanel,
  SwitchActionModalPanel,
} from '../src/components/index.js';
import { RemoteKeyFace } from '../src/components/remotes/keys.js';
import { HausSlider, HausSwitch, HausUiProvider } from '../src/primitives/index.js';
import { SLIDER_SIZES, SWITCH_SIZES } from '../src/styles/controls.js';

describe('HeroUI-styled HausSwitch & HausSlider, Unified Scenes, Device Modals & Storyboard', () => {
  it('configures Liquid Glass capsule switches and magnifying-rail sliders', () => {
    expect(SWITCH_SIZES.md).toMatchObject({
      width: 62,
      height: 26,
      thumbWidth: 37,
      thumbHeight: 23,
      pad: 2,
      travel: 22.47,
    });
    expect(SLIDER_SIZES.md).toEqual({
      height: 40,
      trackHeight: 6,
      magnifiedTrackHeight: 8,
      thumbWidth: 36,
      thumbHeight: 24,
      thumbBoxWidth: 60,
      thumbBoxHeight: 40,
      pad: 0,
      minFill: 18,
    });

    const html = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HausSwitch id="sw-1" checked label="Enable notifications" />
        <HausSlider id="sl-1" label="Volume" valueLabel="30" value={30} min={0} max={100} />
      </HausUiProvider>,
    );
    expect(html).toContain('Enable notifications');
    expect(html).toContain('Volume');
    expect(html).toContain('30');
    expect(html).not.toContain('translate3d(0px, -2px, 0)');
  });

  it('eliminates card hover translateY lift across AutomationTile, RoomsManagerView, and SceneCard', () => {
    const html = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <AutomationTile
          item={{
            entityId: 'automation.switch_1',
            ruleId: 'switch_1',
            name: 'Bedroom Switch 1',
            statusLabel: 'Active',
            enabled: true,
            toggleDisabled: false,
            canEdit: true,
            needsCutover: false,
            cuttingOver: false,
          }}
          onEdit={() => undefined}
          onToggle={() => undefined}
          onCutover={() => undefined}
        />
        <RoomsManagerView
          rooms={[
            { id: 'bed', name: 'Bedroom', iconId: 'bed', iconName: 'bed-double', deviceCount: 4 },
          ]}
          iconOptions={[]}
          query=""
          unassignedCount={1}
          canManage
          hasAnyRooms
          onQueryChange={() => undefined}
          onCreateRoom={() => undefined}
          onOpenDevices={() => undefined}
          onOpenRoom={() => undefined}
          onChangeIcon={() => undefined}
          onAddDevices={() => undefined}
          onEditRoom={() => undefined}
          onDeleteRoom={() => undefined}
        />
        <SceneCard
          name="Netflix And Chill"
          title="Netflix And Chill"
          room="Bedroom"
          source="Hue"
          colors={['#e50914', '#ff5a36']}
          count={4}
          showAccessoryCount={false}
          onActivate={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(html).toContain('min-height:138px');
    expect(html).toContain('scene-source-inline');
    expect(html).not.toContain('178px');
  });

  it('renders unified horizontal SceneCardCollection rail and resolves Hue scene palettes', () => {
    const aurora = resolveNamedScenePalette('Arctic Aurora', 'scene.bedroom_arctic_aurora', true);
    const customHue = resolveNamedScenePalette('Evening Vibe', 'scene.bedroom_evening_vibe', true);
    expect(aurora?.colors.length).toBeGreaterThanOrEqual(3);
    expect(customHue?.colors.length).toBeGreaterThanOrEqual(3);

    const railHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark" viewportWidth={1440}>
        <SceneCardCollection
          horizontal
          showAccessoryCount={false}
          items={[
            {
              entityId: 'scene.bedroom_arctic_aurora',
              name: 'Arctic Aurora',
              title: 'Arctic Aurora',
              room: 'Bedroom',
              source: 'Hue',
              colors: aurora?.colors ?? [],
              count: 4,
              onActivate: () => undefined,
            },
          ]}
        />
      </HausUiProvider>,
    );
    expect(railHtml).toContain('Arctic Aurora');
    expect(railHtml).toContain('width:277.75px');
    expect(railHtml).toContain('gap:11px');

    const mediumGridHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark" viewportWidth={1024}>
        <SceneCardCollection
          items={[
            {
              entityId: 'scene.bedroom_arctic_aurora',
              name: 'Arctic Aurora',
              title: 'Arctic Aurora',
              room: 'Bedroom',
              colors: aurora?.colors ?? [],
              count: 4,
              onActivate: () => undefined,
            },
          ]}
        />
      </HausUiProvider>,
    );
    expect(mediumGridHtml).toContain('repeat(3, minmax(0px, 1fr))');
  });

  it('renders unified device modal panels across all device categories', () => {
    const html = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <LightModalPanel
          idPrefix="l1"
          deviceName="Lamp"
          active
          brightnessPct={80}
          rgb={[255, 180, 90]}
          hue={34}
          saturation={65}
          kelvin={2700}
          canToggle
          canBrightness
          canColor
          canTemperature
          disabled={false}
          presets={[{ name: 'Warm', hex: '#ffb45a', rgb: [255, 180, 90] }]}
          onToggle={() => undefined}
          onBrightness={() => undefined}
          onColorRgb={() => undefined}
          onColorHsv={() => undefined}
          onTemperature={() => undefined}
        />
        <ClimateModalPanel
          idPrefix="c1"
          mode="heat"
          modes={[
            { value: 'off', label: 'Off' },
            { value: 'heat', label: 'Heat' },
          ]}
          currentTempLabel="21.5°C"
          targetTemp={22}
          canSetTemperature
          canSetMode
          disabled={false}
          onTargetTemp={() => undefined}
          onModeChange={() => undefined}
        />
        <CoverModalPanel
          idPrefix="cv1"
          position={50}
          stateLabel="Open"
          canPosition
          canOpen
          canStop
          canClose
          disabled={false}
        />
        <LockModalPanel
          idPrefix="lk1"
          deviceName="Front Door"
          locked
          canToggle
          disabled={false}
          onConfirmAction={() => undefined}
        />
        <FanModalPanel
          idPrefix="fn1"
          active
          percentage={60}
          canToggle
          canPercentage
          disabled={false}
          onToggle={() => undefined}
          onPercentage={() => undefined}
        />
        <SwitchActionModalPanel
          idPrefix="sw1"
          kind="toggle"
          active
          stateLabel="On"
          metrics={[{ label: 'Power', value: '42 W' }]}
          disabled={false}
          onActivate={() => undefined}
        />
        <MediaModalPanel
          idPrefix="mp1"
          title="Track"
          subtitle="Artist"
          playing
          poweredOn
          volumePct={30}
          canPrevious
          canPlayPause
          canNext
          canPower
          canVolume
          canRemote={false}
          disabled={false}
        />
        <ButtonRemoteModalPanel
          buttons={[{ id: 'b1', label: 'Button 1', gestures: ['short release'] }]}
        />
        <SensorValueModalPanel idPrefix="sn1" reading="23.4 °C" />
      </HausUiProvider>,
    );
    expect(html).toContain('aria-label="White color temperature"');
    expect(html).toContain('Thermostat');
    expect(html).toContain('Shade aperture');
    expect(html).toContain('Secured');
    expect(html).toContain('Airflow speed');
    expect(html).toContain('42 W');
    expect(html).toContain('sw1-orb');
    expect(html).not.toContain('sw1-toggle');
    expect(html).not.toContain('Power state');
    expect(html).toContain('Button 1');
    expect(html).toContain('23.4 °C');
  });

  it('renders HausComponentStoryboard starting with console, Haus ASCII logo, and 2x8 ANSI color blocks', () => {
    expect(HAUS_ASCII_LOGO_LINES.length).toBeGreaterThanOrEqual(10);
    expect(ANSI_TERMINAL_SWATCHES).toHaveLength(2);
    expect(ANSI_TERMINAL_SWATCHES[0]).toHaveLength(8);
    expect(ANSI_TERMINAL_SWATCHES[1]).toHaveLength(8);

    expect(isStoryboardToggleShortcut({ key: 'U', metaKey: true, shiftKey: true })).toBe(true);
    expect(isStoryboardToggleShortcut({ key: 'u', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(isStoryboardToggleShortcut({ key: '`', altKey: true })).toBe(true);
    expect(isStoryboardToggleShortcut({ key: 'k', metaKey: true })).toBe(false);

    const html = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HausComponentStoryboard rendererName="Test Host" onClose={() => undefined} />
      </HausUiProvider>,
    );
    expect(html).toContain('hausfetch');
    expect(html).toContain('H · A · U · S');
    expect(html).toContain('haus@design-system.local');
    expect(html).toContain('storyboard-ansi-palette');
  });

  it('renders Apple TV MediaModalPanel with Remotes-styled ring, keys, apps, mute, and adaptive layout', () => {
    const commonProps = {
      idPrefix: 'atv1',
      title: 'Midnight City',
      subtitle: 'M83',
      appName: 'YouTube',
      source: 'YouTube',
      sources: ['YouTube', 'Netflix', 'Prime Video'],
      isAppleTv: true,
      playing: true,
      poweredOn: true,
      volumePct: 45,
      muted: false,
      canPrevious: true,
      canPlayPause: true,
      canNext: true,
      canPower: true,
      canVolume: true,
      canMute: true,
      canSelectSource: true,
      canRemote: true,
      disabled: false,
      onPrevious: () => undefined,
      onPlayPause: () => undefined,
      onNext: () => undefined,
      onPower: () => undefined,
      onVolume: () => undefined,
      onToggleMute: () => undefined,
      onSelectSource: () => undefined,
      onRemoteCommand: () => undefined,
    };

    const desktopHtml = renderToStaticMarkup(
      <HausUiProvider
        mode="dark"
        viewport={{
          width: 1280,
          height: 800,
          dpr: 2,
          reducedMotion: false,
          reducedTransparency: false,
          highContrast: false,
        }}
      >
        <MediaModalPanel {...commonProps} />
      </HausUiProvider>,
    );
    expect(desktopHtml).toContain('data-haus-apple-tv-remote="remotes-style"');
    expect(desktopHtml).toContain('data-haus-kind="remote-ring"');
    expect(desktopHtml).toContain('data-haus-kind="remote-key"');
    expect(desktopHtml).toContain('Siri Remote');
    expect(desktopHtml).toContain('Apps &amp; Inputs');
    expect(desktopHtml).toContain('Netflix');
    expect(desktopHtml).toContain('aria-label="Mute volume"');
    expect(desktopHtml).toContain('data-haus-glass-rim="circle"');
    expect(desktopHtml).toContain('d="M7 21h10"');
    expect(desktopHtml).not.toContain('>OK<');
    expect(desktopHtml).toContain('width:236px');
    expect(desktopHtml).toContain('transition:background-color 120ms');

    const tintedRemoteHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <MediaModalPanel {...commonProps} muted />
        <RemoteKeyFace
          keyDef={{ label: 'Off', icon: 'power', tone: 'danger' }}
          width={44}
          height={44}
          shape="squircle"
          ariaLabel="Power off"
          onPress={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(tintedRemoteHtml).toContain('data-rim-mode="tint"');
    expect(tintedRemoteHtml).toContain('data-haus-glass-rim="control"');

    const mobileHtml = renderToStaticMarkup(
      <HausUiProvider
        mode="light"
        viewport={{
          width: 390,
          height: 844,
          dpr: 2,
          reducedMotion: false,
          reducedTransparency: false,
          highContrast: false,
        }}
      >
        <MediaModalPanel {...commonProps} />
      </HausUiProvider>,
    );
    expect(mobileHtml).toContain('data-haus-apple-tv-remote="remotes-style"');
    expect(mobileHtml).not.toContain('width:236px');
  });
});

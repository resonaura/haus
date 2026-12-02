/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  hsvToRgbTriplet,
  lightActiveEffect,
  lightDisableEffect,
  lightEffectOptions,
  removeSavedLightPreset,
  resolveLightCapabilities,
  upsertSavedLightPreset,
} from '@haus/core/optimistic';
import { friendlyEntityLabel } from '@haus/core/transport';
import type { Preferences } from '@haus/core/preferences';
import { buildAction as haBuildAction } from '@haus/ha/view/controls/action';
import { resolveCapabilities as haResolveCapabilities } from '@haus/ha/view/capabilities';
import type { HausAction, Snapshot } from '@haus/ha/types';
import type { HausAccessory } from '@haus/ha/view/types';
import {
  DeviceDetailsTab,
  LightModalPanel,
  SwitchActionModalPanel,
  type SecondaryEntityControlItem,
} from '@haus/ui/components';
import { REACT_NATIVE_CONTENT_HOST } from '@haus/ui/native';
import { HausUiProvider } from '@haus/ui/primitives';
import { mobileHaptics } from '../platform/haptics';

export function MobileDeviceSheet({
  accessory,
  snapshot,
  preferences,
  dark,
  disabled,
  onClose,
  onTriggerActions,
  onPatchPreferences,
}: {
  readonly accessory?: HausAccessory;
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly dark: boolean;
  readonly disabled: boolean;
  readonly onClose: () => void;
  readonly onTriggerActions: (actions: readonly HausAction[]) => void;
  readonly onPatchPreferences?: (patch: Partial<Preferences>) => Promise<void>;
}) {
  const { width, height } = useWindowDimensions();
  const [detailsView, setDetailsView] = useState(false);

  useEffect(() => {
    setDetailsView(false);
  }, [accessory?.id]);

  if (!accessory) return null;

  const entity = accessory.state;
  const domain = entity.entity_id.split('.')[0] ?? '';
  const area = snapshot.areas.find((a) => a.area_id === accessory.areaId);
  const targets = accessory.lightGroup
    ? accessory.lightGroup.members.map((m) => m.state)
    : [entity];

  const dispatch = (intent: string, value?: unknown) => {
    const actions: HausAction[] = [];
    for (const targetEntity of targets) {
      try {
        actions.push(haBuildAction(targetEntity, intent, value));
      } catch {
        // Ignore target entities that do not support the action.
      }
    }
    if (actions.length) onTriggerActions(actions);
  };

  const caps =
    domain === 'light'
      ? resolveLightCapabilities(entity, {
          services: snapshot.services,
          allEntities: snapshot.states,
          declaredCapabilities: accessory.capabilities,
          adaptiveConfig: preferences.adaptiveLighting?.[entity.entity_id],
        })
      : undefined;

  const secondaryItems: SecondaryEntityControlItem[] = accessory.secondaryEntities.map((sec) => {
    const eid = sec.entity_id;
    const secDomain = eid.split('.')[0] ?? '';
    const unit =
      typeof sec.attributes.unit_of_measurement === 'string'
        ? ` ${sec.attributes.unit_of_measurement}`
        : '';
    const kind: SecondaryEntityControlItem['kind'] =
      secDomain === 'switch' || secDomain === 'input_boolean'
        ? 'switch'
        : secDomain === 'button' || secDomain === 'input_button'
          ? 'button'
          : 'readonly';
    return {
      id: eid,
      label: friendlyEntityLabel(sec, accessory.name),
      kind,
      valueText: `${sec.state}${unit}`,
      checked: sec.state === 'on',
    };
  });

  const metadata = [
    { label: 'Name', value: accessory.name },
    { label: 'Room', value: area?.name ?? 'Home' },
    { label: 'Entity', value: entity.entity_id, mono: true },
    { label: 'Manufacturer', value: accessory.manufacturer ?? '—' },
    { label: 'Model', value: accessory.model ?? '—' },
    { label: 'State', value: entity.state },
  ];

  const titleColor = dark ? '#f5f5f7' : '#1d1d1f';
  const secondaryColor = dark ? '#98989f' : '#6e6e73';
  const surfaceBg = dark ? '#1c1c1e' : '#f8f8fa';
  const borderColor = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.09)';

  return (
    <Modal
      visible
      transparent
      animationType="slide"
      onRequestClose={onClose}
      supportedOrientations={['portrait', 'landscape']}
    >
      <KeyboardAvoidingView
        style={sheetStyles.backdropWrap}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable
          accessibilityLabel="Close device sheet"
          onPress={onClose}
          style={sheetStyles.scrim}
        />
        <SafeAreaView
          edges={['bottom', 'left', 'right']}
          style={[
            sheetStyles.sheet,
            {
              backgroundColor: surfaceBg,
              borderColor,
              maxHeight: Math.round(height * 0.9),
            },
          ]}
        >
          <View style={sheetStyles.handleRow}>
            <View
              style={[
                sheetStyles.handle,
                { backgroundColor: dark ? 'rgba(255,255,255,0.28)' : 'rgba(0,0,0,0.22)' },
              ]}
            />
          </View>

          <View style={sheetStyles.header}>
            {detailsView ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Back to controls"
                onPress={() => setDetailsView(false)}
                style={sheetStyles.iconBtn}
              >
                <Text style={{ color: titleColor, fontSize: 15, fontWeight: '600' }}>‹ Back</Text>
              </Pressable>
            ) : (
              <View style={sheetStyles.iconPlaceholder} />
            )}

            <View style={sheetStyles.headerTitles}>
              <Text numberOfLines={1} style={[sheetStyles.title, { color: titleColor }]}>
                {accessory.name}
              </Text>
              <Text numberOfLines={1} style={[sheetStyles.subtitle, { color: secondaryColor }]}>
                {area?.name ?? 'Home'}
              </Text>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close"
              onPress={onClose}
              style={[
                sheetStyles.iconBtn,
                { backgroundColor: dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.07)' },
              ]}
            >
              <Text style={{ color: titleColor, fontSize: 16, fontWeight: '600' }}>✕</Text>
            </Pressable>
          </View>

          <ScrollView
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={sheetStyles.scrollContent}
          >
            <HausUiProvider
              contentHost={REACT_NATIVE_CONTENT_HOST}
              mode={dark ? 'dark' : 'light'}
              viewport={{
                width: Math.min(width, 480),
                height,
                dpr: 2,
                reducedMotion: false,
                reducedTransparency: false,
                highContrast: false,
              }}
              haptics={mobileHaptics}
            >
              {detailsView ? (
                <DeviceDetailsTab
                  metadata={metadata}
                  secondaryEntities={secondaryItems}
                  disabled={disabled}
                  onToggleSecondary={(eid) => {
                    const sec = accessory.secondaryEntities.find((item) => item.entity_id === eid);
                    if (sec) onTriggerActions([haBuildAction(sec, 'toggle')]);
                  }}
                  onPressSecondary={(eid) => {
                    const sec = accessory.secondaryEntities.find((item) => item.entity_id === eid);
                    if (sec) onTriggerActions([haBuildAction(sec, 'press')]);
                  }}
                  onSelectSecondary={(eid, opt) => {
                    const sec = accessory.secondaryEntities.find((item) => item.entity_id === eid);
                    if (sec) onTriggerActions([haBuildAction(sec, 'select', opt)]);
                  }}
                />
              ) : caps ? (
                <LightModalPanel
                  idPrefix={`mobile-${accessory.id}`}
                  deviceName={accessory.name}
                  entity={entity}
                  capabilities={caps}
                  allEntities={snapshot.states}
                  adaptiveConfig={preferences.adaptiveLighting?.[entity.entity_id]}
                  savedPresets={preferences.lightPresets}
                  active={caps.isOn}
                  brightnessPct={caps.brightnessPct}
                  rgb={caps.rgb}
                  hue={caps.hue}
                  saturation={caps.saturation}
                  kelvin={caps.kelvin ?? undefined}
                  minKelvin={caps.minKelvin}
                  maxKelvin={caps.maxKelvin}
                  canToggle={caps.canToggle}
                  canBrightness={caps.canDim}
                  canColor={caps.canColor}
                  canTemperature={caps.canColorTemp}
                  effects={caps.canEffect ? lightEffectOptions(entity) : []}
                  activeEffect={lightActiveEffect(entity)}
                  stopEffect={lightDisableEffect(entity)}
                  disabled={disabled}
                  onToggle={() => dispatch('toggle')}
                  onBrightness={(pctVal) => dispatch('brightness', pctVal)}
                  onColorRgb={(nextRgb) => dispatch('color', nextRgb)}
                  onColorHsv={(h, s) => dispatch('color', [...hsvToRgbTriplet(h, s)])}
                  onTemperature={(kelvin) => dispatch('temperature', kelvin)}
                  onToggleAdaptiveLighting={(enabled) => {
                    if (caps.adaptive.managedBy === 'native' && caps.adaptive.nativeEntityId) {
                      const nativeEntity = snapshot.states.find(
                        (s) => s.entity_id === caps.adaptive.nativeEntityId,
                      );
                      if (nativeEntity) {
                        onTriggerActions([haBuildAction(nativeEntity, 'toggle')]);
                        return;
                      }
                    }
                    void onPatchPreferences?.({
                      adaptiveLighting: {
                        ...preferences.adaptiveLighting,
                        [entity.entity_id]: {
                          ...preferences.adaptiveLighting?.[entity.entity_id],
                          enabled,
                          managedBy: 'haus',
                          manualOverride: false,
                          updatedAt: Date.now(),
                        },
                      },
                    });
                  }}
                  onSavePreset={() => {
                    const next = upsertSavedLightPreset(
                      preferences.lightPresets,
                      caps.activeMode === 'color'
                        ? {
                            kind: 'color',
                            rgb: caps.rgb,
                            hue: caps.hue,
                            saturation: caps.saturation,
                            hex: caps.hex,
                          }
                        : { kind: 'white', kelvin: caps.kelvin ?? 3000 },
                    );
                    void onPatchPreferences?.({ lightPresets: next });
                  }}
                  onRemovePreset={(presetId) => {
                    void onPatchPreferences?.({
                      lightPresets: removeSavedLightPreset(preferences.lightPresets, presetId),
                    });
                  }}
                  onSelectEffect={(effect) => dispatch('effect', effect)}
                  onOpenDetails={() => setDetailsView(true)}
                />
              ) : (
                <SwitchActionModalPanel
                  idPrefix={`mobile-${accessory.id}`}
                  kind={
                    haResolveCapabilities(entity, snapshot.services).includes('toggle')
                      ? 'toggle'
                      : 'press'
                  }
                  deviceAction={entity.state === 'on' ? 'off' : 'on'}
                  active={entity.state === 'on'}
                  stateLabel={entity.state}
                  iconName="power"
                  metrics={[]}
                  disabled={disabled}
                  onActivate={
                    haResolveCapabilities(entity, snapshot.services).includes('toggle')
                      ? () => dispatch('toggle')
                      : undefined
                  }
                />
              )}
            </HausUiProvider>
          </ScrollView>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const sheetStyles = StyleSheet.create({
  backdropWrap: { flex: 1, justifyContent: 'flex-end' },
  scrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.48)',
  },
  sheet: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
  },
  handleRow: { alignItems: 'center', paddingTop: 10, paddingBottom: 4 },
  handle: { width: 38, height: 4.5, borderRadius: 3 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  headerTitles: { flex: 1, alignItems: 'center', paddingHorizontal: 8 },
  title: { fontSize: 18, fontWeight: '700' },
  subtitle: { fontSize: 12.5, marginTop: 2 },
  iconBtn: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconPlaceholder: { width: 44, height: 44 },
  scrollContent: { paddingHorizontal: 18, paddingBottom: 20, paddingTop: 4 },
});

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type * as ExpoHaptics from 'expo-haptics';
import { unavailable, type HapticBackend } from '../backend.js';
import type { NativeVibrationDriver } from './index.js';
import type { HapticState } from '../contracts.js';

export function nativeHapticControls(platform: string): HapticState['controls'] {
  return platform === 'ios' || platform === 'android'
    ? { input: 'touch', intensity: false, delay: false, profiles: platform === 'ios' }
    : undefined;
}

/** Platform mapping is injectable so fixtures exercise routing without firing a motor. */
export function nativeHapticBackend(
  platform: string,
  api: Pick<
    typeof ExpoHaptics,
    | 'AndroidHaptics'
    | 'ImpactFeedbackStyle'
    | 'selectionAsync'
    | 'impactAsync'
    | 'performAndroidHapticsAsync'
  >,
  vibration?: NativeVibrationDriver,
  androidApi = 0,
): HapticBackend {
  if (platform !== 'ios' && platform !== 'android')
    return unavailable('System haptics are unavailable on this platform.');
  let closed = false,
    generation = 0;
  return {
    capability: 'available',
    description:
      platform === 'ios'
        ? 'iOS system haptics · availability follows the device and system settings.'
        : 'Android system haptics · effects adapt to the device and system settings.',
    controls: nativeHapticControls(platform),
    claimInput: (source) => !closed && source === 'touch',
    async pulse(preferences, kind) {
      if (closed) return false;
      const token = generation;
      if (platform === 'android') {
        if (
          vibration &&
          (kind === 'lock' || kind === 'unlock') &&
          (await vibration.play({
            type: 'preset',
            preset: kind === 'lock' ? 'heavy-click' : 'double-click',
          }))
        )
          return true;
        if (closed || token !== generation) return true;
        const modern = androidApi >= 34,
          confirmation = androidApi >= 30;
        const effects = {
          detent: modern ? api.AndroidHaptics.Segment_Frequent_Tick : api.AndroidHaptics.Clock_Tick,
          'power-on': modern ? api.AndroidHaptics.Toggle_On : api.AndroidHaptics.Context_Click,
          'power-off': modern
            ? api.AndroidHaptics.Toggle_Off
            : androidApi >= 27
              ? api.AndroidHaptics.Keyboard_Release
              : api.AndroidHaptics.Clock_Tick,
          lock: confirmation ? api.AndroidHaptics.Confirm : api.AndroidHaptics.Long_Press,
          unlock: confirmation
            ? api.AndroidHaptics.Gesture_End
            : androidApi >= 27
              ? api.AndroidHaptics.Virtual_Key_Release
              : api.AndroidHaptics.Virtual_Key,
        };
        await api.performAndroidHapticsAsync(effects[kind]);
      } else if (kind === 'detent') await api.selectionAsync();
      else {
        const soft = preferences.style === 'soft';
        const effects = {
          'power-on': soft ? api.ImpactFeedbackStyle.Light : api.ImpactFeedbackStyle.Rigid,
          'power-off': api.ImpactFeedbackStyle.Soft,
          lock: soft ? api.ImpactFeedbackStyle.Medium : api.ImpactFeedbackStyle.Heavy,
          unlock: soft ? api.ImpactFeedbackStyle.Light : api.ImpactFeedbackStyle.Medium,
        };
        await api.impactAsync(effects[kind]);
      }
      return true;
    },
    vibrate: vibration
      ? (effect) => (closed ? Promise.resolve(false) : vibration.play(effect))
      : undefined,
    cancel: () => {
      generation++;
      vibration?.cancel();
    },
    close() {
      closed = true;
      generation++;
      vibration?.cancel();
    },
  };
}

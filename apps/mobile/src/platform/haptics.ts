/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { AppState, Platform } from 'react-native';
import { createMMKV } from 'react-native-mmkv';
import { openNativeHaptics, androidVibrationDriver } from '@haus/haptics/native';

const storage = createMMKV({ id: 'haus-haptics' });
export const mobileHaptics = openNativeHaptics({
  platform: Platform.OS,
  androidApi:
    Platform.OS === 'android' && typeof Platform.Version === 'number'
      ? Platform.Version
      : undefined,
  active: () => AppState.currentState === 'active',
  read: () => storage.getString('preferences'),
  write: (value) => storage.set('preferences', value),
  vibration: Platform.OS === 'android' ? androidVibrationDriver() : undefined,
});

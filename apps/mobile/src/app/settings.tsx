/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useColorScheme } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { HausButton, HausScrollArea, HausUiProvider, Stack, px, insets } from '@haus/ui';
import { HapticSettingsPanel } from '@haus/ui/components';
import { REACT_NATIVE_CONTENT_HOST } from '@haus/ui/native';
import { mobileHaptics } from '../platform/haptics';

export default function Settings() {
  const router = useRouter(),
    dark = useColorScheme() !== 'light';
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: dark ? '#101012' : '#f5f5f7' }}>
      <HausUiProvider
        contentHost={REACT_NATIVE_CONTENT_HOST}
        mode={dark ? 'dark' : 'light'}
        haptics={mobileHaptics}
      >
        <HausScrollArea style={{ layout: { flexGrow: 1, padding: insets(20) } }}>
          <Stack gapPx={20} style={{ layout: { padding: { bottom: px(24) } } }}>
            <HausButton variant="ghost" onPress={() => router.back()}>
              Back
            </HausButton>
            <HapticSettingsPanel />
          </Stack>
        </HausScrollArea>
      </HausUiProvider>
    </SafeAreaView>
  );
}

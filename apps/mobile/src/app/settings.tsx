/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useColorScheme } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { KgxButton, KgxScrollArea, KgxUiProvider, Stack } from '@kgx/ui';
import { px, insets } from '@kgx/ir';
import { HapticSettingsPanel } from '@haus/ui/components';
import { REACT_NATIVE_CONTENT_HOST } from '@kgx/renderer-mobile';
import { mobileHaptics } from '../platform/haptics';

export default function Settings() {
  const router = useRouter(),
    dark = useColorScheme() !== 'light';
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: dark ? '#101012' : '#f5f5f7' }}>
      <KgxUiProvider
        contentHost={REACT_NATIVE_CONTENT_HOST}
        mode={dark ? 'dark' : 'light'}
        haptics={mobileHaptics}
      >
        <KgxScrollArea style={{ layout: { flexGrow: 1, padding: insets(20) } }}>
          <Stack gapPx={20} style={{ layout: { padding: { bottom: px(24) } } }}>
            <KgxButton variant="plain" onPress={() => router.back()}>
              Back
            </KgxButton>
            <HapticSettingsPanel />
          </Stack>
        </KgxScrollArea>
      </KgxUiProvider>
    </SafeAreaView>
  );
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useColorScheme } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { KgxButton, KgxScrollArea, KgxUiProvider, Row, Stack, Text } from '@kgx/ui';
import { insets, px } from '@kgx/ir';
import { UniversalMediaWorkspace } from '@haus/ui/components';
import { REACT_NATIVE_CONTENT_HOST } from '@kgx/renderer-mobile';
import { useMobileMediaWorkspaceProps } from '../media/session-bridge';
import { mobileHaptics } from '../platform/haptics';

export default function MobileMediaScreen() {
  const router = useRouter();
  const dark = useColorScheme() !== 'light';
  const workspaceProps = useMobileMediaWorkspaceProps();

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: dark ? '#101012' : '#f5f5f7' }}>
      <KgxUiProvider
        contentHost={REACT_NATIVE_CONTENT_HOST}
        mode={dark ? 'dark' : 'light'}
        haptics={mobileHaptics}
      >
        <KgxScrollArea style={{ layout: { flexGrow: 1, padding: insets(20) } }}>
          <Stack gapPx={18} style={{ layout: { padding: { bottom: px(28) } } }}>
            <Row justify="between" align="center">
              <KgxButton variant="plain" onPress={() => router.back()}>
                Back
              </KgxButton>
              <Text size={15} weight={600}>
                Audio & Intercom
              </Text>
            </Row>
            <UniversalMediaWorkspace {...workspaceProps} />
          </Stack>
        </KgxScrollArea>
      </KgxUiProvider>
    </SafeAreaView>
  );
}

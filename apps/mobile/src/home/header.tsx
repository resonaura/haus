/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { homeScreenStyles as styles } from './screen-styles';
export function HomeHeaderActions({
  roomId,
  connection,
  busy,
  dark,
  onRooms,
  onReconnect,
  onSignOut,
}: {
  roomId?: string;
  connection: string;
  busy: boolean;
  dark: boolean;
  onRooms: () => void;
  onReconnect: () => void;
  onSignOut: () => void;
}) {
  const router = useRouter();
  const titleColor = { color: dark ? '#f4f4f5' : '#18181b' },
    secondaryColor = { color: dark ? '#a1a1aa' : '#71717a' };
  return (
    <View style={styles.headerActions}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Audio and Intercom"
        onPress={() => router.push('/media')}
        style={styles.textButton}
      >
        <Text style={[styles.textButtonLabel, titleColor]}>Audio</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Haptic settings"
        onPress={() => router.push('/settings')}
        style={styles.textButton}
      >
        <Text style={[styles.textButtonLabel, secondaryColor]}>Feedback</Text>
      </Pressable>
      {roomId && (
        <Pressable accessibilityRole="button" onPress={onRooms} style={styles.textButton}>
          <Text style={[styles.textButtonLabel, titleColor]}>All rooms</Text>
        </Pressable>
      )}
      {connection !== 'connected' && (
        <Pressable
          accessibilityRole="button"
          onPress={onReconnect}
          style={[styles.button, dark ? styles.buttonDark : styles.buttonLight]}
        >
          <Text style={[styles.buttonLabel, titleColor]}>Retry</Text>
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={onSignOut}
        style={styles.textButton}
      >
        <Text style={[styles.textButtonLabel, secondaryColor]}>Sign out</Text>
      </Pressable>
    </View>
  );
}

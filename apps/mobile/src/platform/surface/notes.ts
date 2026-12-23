/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as BackgroundTask from 'expo-background-task';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import type { SurfaceDevice } from '@haus/client/surface';
import { LOOK_TASK } from './look';

const CHANNEL = 'danger';
/** The least the systems allow. How often it really is, they decide. */
const EVERY_MINUTES = 15;

const granted = ({ granted: all, ios }: Notifications.NotificationPermissionsStatus): boolean =>
  all || ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;

async function openChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNEL, {
    name: 'Danger at home',
    description: 'Smoke, gas and water',
    importance: Notifications.AndroidImportance.HIGH,
    // A locked screen says that there is something, and not what and where.
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
  });
}

export function systemNotes(): NonNullable<SurfaceDevice['notes']> {
  return {
    async ask() {
      await openChannel();
      return granted(await Notifications.requestPermissionsAsync());
    },
    allowed: async () => granted(await Notifications.getPermissionsAsync()),
    async tell({ id, title, text, link }) {
      await openChannel();
      await Notifications.scheduleNotificationAsync({
        identifier: id,
        content: { title, body: text, sound: 'default', data: { url: link } },
        trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
      });
    },
    async take(ids) {
      await Promise.all(ids.map((id) => Notifications.dismissNotificationAsync(id)));
    },
    async wake(on) {
      const known = await TaskManager.isTaskRegisteredAsync(LOOK_TASK);
      if (on && !known)
        await BackgroundTask.registerTaskAsync(LOOK_TASK, { minimumInterval: EVERY_MINUTES });
      if (!on && known) await BackgroundTask.unregisterTaskAsync(LOOK_TASK);
    },
  };
}

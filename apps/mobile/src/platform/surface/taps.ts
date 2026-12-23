/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { requireOptionalNativeModule } from 'expo';

/** A tap on a notification opens the page that it is about. */
export function followNotes(open: (link: string) => void): () => void {
  if (!requireOptionalNativeModule('ExpoNotifications')) return () => undefined;
  const Notifications = require('expo-notifications') as typeof import('expo-notifications');
  const follow = (response: import('expo-notifications').NotificationResponse | null) => {
    const url = response?.notification.request.content.data?.['url'];
    if (typeof url !== 'string') return;
    Notifications.clearLastNotificationResponse();
    open(url);
  };
  // The tap may have been what started the app.
  follow(Notifications.getLastNotificationResponse());
  const subscription = Notifications.addNotificationResponseReceivedListener(follow);
  return () => subscription.remove();
}

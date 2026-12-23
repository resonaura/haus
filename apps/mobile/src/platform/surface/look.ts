/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { requireOptionalNativeModule } from 'expo';

export const LOOK_TASK = 'haus.look';

/**
 * What the system runs when it wakes the app. It has to be known before anything is drawn, also when
 * nothing will be. A phone that is locked keeps its secrets, and then there is nothing to look at.
 */
export function defineLook(): void {
  if (!['ExpoBackgroundTask', 'ExpoTaskManager'].every(requireOptionalNativeModule)) return;
  const TaskManager = require('expo-task-manager') as typeof import('expo-task-manager');
  const { BackgroundTaskResult } =
    require('expo-background-task') as typeof import('expo-background-task');
  TaskManager.defineTask(LOOK_TASK, async () => {
    const { AppState } = require('react-native') as typeof import('react-native');
    if (AppState.currentState === 'active') return BackgroundTaskResult.Success;
    const { holdRuntime } = require('../../home/alive') as typeof import('../../home/alive');
    const { runtime, release } = holdRuntime();
    try {
      runtime.setActive(false);
      await runtime.look();
      return BackgroundTaskResult.Success;
    } catch {
      return BackgroundTaskResult.Failed;
    } finally {
      release();
    }
  });
}

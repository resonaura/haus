/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { MouseEvent } from 'react';
import type { PressableProps } from './elements.js';
import { deviceHapticEffect, type HapticPort, type HapticInput } from '../controls/haptics.js';

/** Only an explicitly tagged device command opts in. Navigation and synthetic activation stay quiet. */
export function withHapticFeedback(input: PressableProps, haptics?: HapticPort) {
  return {
    ...input,
    onActivate: input.onActivate
      ? (event?: { readonly source: HapticInput }) => {
          if (
            !input.disabled &&
            input.deviceAction &&
            (event?.source === 'pointer' || event?.source === 'touch')
          )
            haptics?.perform(deviceHapticEffect(input.deviceAction), event.source);
          input.onActivate?.();
        }
      : undefined,
    onPress: input.onPress
      ? (event: MouseEvent<HTMLButtonElement>) => {
          if (
            !input.disabled &&
            !input.onActivate &&
            input.deviceAction &&
            event.isTrusted &&
            event.detail > 0 &&
            event.button === 0
          )
            haptics?.perform(deviceHapticEffect(input.deviceAction), 'pointer');
          input.onPress?.(event);
        }
      : undefined,
  };
}

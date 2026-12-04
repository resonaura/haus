/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type { ControlSize } from '../../tokens/controls.js';

export const ModalControlSizeContext = React.createContext<ControlSize | undefined>(undefined);
export const GlassWithinContext = React.createContext<boolean>(false);
export const ButtonGroupContext = React.createContext<boolean>(false);

export function useControlSize(explicit?: ControlSize, fallback: ControlSize = 'md'): ControlSize {
  const modalSize = React.useContext(ModalControlSizeContext);
  return explicit ?? modalSize ?? fallback;
}

export function useControllable<T, Out extends T = T>(
  controlled: T | undefined,
  defaultValue: T,
  onChange?: (value: Out) => void,
): readonly [T, (next: Out) => void] {
  const [uncontrolled, setUncontrolled] = React.useState(defaultValue);
  const isControlled = controlled !== undefined;
  const current = isControlled ? controlled : uncontrolled;
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;

  const set = React.useCallback(
    (next: Out) => {
      if (!isControlled) setUncontrolled(next);
      onChangeRef.current?.(next);
    },
    [isControlled],
  );

  return [current, set] as const;
}

/** How long a press rests on a control before it claims a touch gesture (in ms). */
export const HOLD_MS = 200;

export function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function held(at: number, moved: boolean): boolean {
  return moved || nowMs() - at >= HOLD_MS;
}

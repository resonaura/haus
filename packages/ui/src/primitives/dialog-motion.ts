/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type { UiMotionSpec } from '../ir/motion.js';

export type DialogMotionPreset = 'default' | 'zoom';

export const DIALOG_EXIT_DURATION_MS = 160;
export const DIALOG_ENTER_EASE = [0.22, 1, 0.36, 1] as const;
export const DIALOG_EXIT_EASE = [0.4, 0, 1, 1] as const;

export const DIALOG_ZOOM_ENTER_DURATION_MS = 220;
export const DIALOG_ZOOM_EXIT_DURATION_MS = 175;
export const DIALOG_ZOOM_UNMOUNT_MS = 190;
export const DIALOG_ZOOM_ENTER_EASE = [0.25, 0.85, 0.35, 1] as const;
export const DIALOG_ZOOM_EXIT_EASE = [0.32, 0, 0.67, 1] as const;

export function dialogEnterDurationMs(preset: DialogMotionPreset = 'default'): number {
  return preset === 'zoom' ? DIALOG_ZOOM_ENTER_DURATION_MS : 210;
}

export function dialogExitDurationMs(preset: DialogMotionPreset = 'default'): number {
  return preset === 'zoom' ? DIALOG_ZOOM_UNMOUNT_MS : DIALOG_EXIT_DURATION_MS;
}

export const HausDialogCloseContext = React.createContext<(() => void) | null>(null);
export const HausDialogClosingContext = React.createContext<boolean>(false);
export const HausDialogAnimatingContext = React.createContext<boolean>(false);

/** Returns a close trigger that plays the dialog's smooth exit animation before unmounting. */
export function useHausDialogClose(): (() => void) | null {
  return React.useContext(HausDialogCloseContext);
}

/** Returns whether the enclosing dialog is currently playing its exit transition. */
export function useHausDialogClosing(): boolean {
  return React.useContext(HausDialogClosingContext);
}

/** Returns whether the enclosing dialog is currently running its enter or exit transition. */
export function useHausDialogAnimating(): boolean {
  return React.useContext(HausDialogAnimatingContext);
}

/** Manages smooth enter/exit lifecycle for dialogs rendered via either `open` toggles or conditional unmount. */
export function useDialogTransition({
  open,
  reducedMotion,
  onClose,
  enterDurationMs = 0,
  exitDurationMs = DIALOG_EXIT_DURATION_MS,
}: {
  readonly open: boolean;
  readonly reducedMotion: boolean;
  readonly onClose: () => void;
  readonly enterDurationMs?: number;
  readonly exitDurationMs?: number;
}): {
  readonly mounted: boolean;
  readonly entering: boolean;
  readonly closing: boolean;
  readonly animating: boolean;
  readonly requestClose: () => void;
} {
  const enterMs = reducedMotion ? 0 : enterDurationMs;
  const exitMs = reducedMotion ? 0 : exitDurationMs;
  const [mounted, setMounted] = React.useState(open);
  const [entering, setEntering] = React.useState(() => open && enterMs > 0);
  const [closing, setClosing] = React.useState(false);
  const closingRef = React.useRef(false);
  const enterTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;

  const clearEnterTimer = React.useCallback(() => {
    if (enterTimerRef.current !== null) {
      clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
  }, []);

  const clearExitTimer = React.useCallback(() => {
    if (exitTimerRef.current !== null) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  }, []);

  React.useEffect(
    () => () => {
      clearEnterTimer();
      clearExitTimer();
    },
    [clearEnterTimer, clearExitTimer],
  );

  React.useEffect(() => {
    if (open) {
      clearExitTimer();
      closingRef.current = false;
      setMounted(true);
      setClosing(false);
      clearEnterTimer();
      if (enterMs > 0) {
        setEntering(true);
        enterTimerRef.current = setTimeout(() => {
          enterTimerRef.current = null;
          setEntering(false);
        }, enterMs + 15);
      } else {
        setEntering(false);
      }
      return;
    }
    clearEnterTimer();
    setEntering(false);
    if (!mounted) return;
    if (exitMs <= 0) {
      closingRef.current = false;
      setMounted(false);
      setClosing(false);
      return;
    }
    closingRef.current = true;
    setClosing(true);
    clearExitTimer();
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      closingRef.current = false;
      setMounted(false);
      setClosing(false);
    }, exitMs);
  }, [open, mounted, enterMs, exitMs, clearEnterTimer, clearExitTimer]);

  const requestClose = React.useCallback(() => {
    clearEnterTimer();
    setEntering(false);
    if (exitMs <= 0) {
      closingRef.current = false;
      onCloseRef.current();
      return;
    }
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    clearExitTimer();
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      closingRef.current = false;
      onCloseRef.current();
    }, exitMs);
  }, [exitMs, clearEnterTimer, clearExitTimer]);

  return { mounted, entering, closing, animating: entering || closing, requestClose };
}

const BACKDROP_MOTION_OPEN: UiMotionSpec = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  durationMs: 180,
  ease: DIALOG_ENTER_EASE,
};

const BACKDROP_MOTION_CLOSE: UiMotionSpec = {
  initial: { opacity: 0 },
  animate: { opacity: 0 },
  durationMs: 150,
  ease: DIALOG_EXIT_EASE,
};

const BACKDROP_ZOOM_MOTION_OPEN: UiMotionSpec = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  durationMs: 190,
  ease: DIALOG_ZOOM_ENTER_EASE,
};

const BACKDROP_ZOOM_MOTION_CLOSE: UiMotionSpec = {
  initial: { opacity: 0 },
  animate: { opacity: 0 },
  durationMs: 165,
  ease: DIALOG_ZOOM_EXIT_EASE,
};

const PANEL_MOTION_OPEN: UiMotionSpec = {
  initial: { opacity: 0, scale: 0.96, y: 10 },
  animate: { opacity: 1, scale: 1, y: 0 },
  durationMs: 210,
  ease: DIALOG_ENTER_EASE,
  originX: 0.5,
  originY: 0.5,
};

const PANEL_MOTION_CLOSE: UiMotionSpec = {
  initial: { opacity: 0, scale: 0.96, y: 10 },
  animate: { opacity: 0, scale: 0.96, y: 8 },
  durationMs: 155,
  ease: DIALOG_EXIT_EASE,
  originX: 0.5,
  originY: 0.5,
};

const PANEL_ZOOM_MOTION_OPEN: UiMotionSpec = {
  initial: { opacity: 0, scale: 0.93 },
  animate: { opacity: 1, scale: 1 },
  durationMs: DIALOG_ZOOM_ENTER_DURATION_MS,
  ease: DIALOG_ZOOM_ENTER_EASE,
  originX: 0.5,
  originY: 0.5,
};

const PANEL_ZOOM_MOTION_CLOSE: UiMotionSpec = {
  initial: { opacity: 0, scale: 0.93 },
  animate: { opacity: 0, scale: 0.93 },
  durationMs: DIALOG_ZOOM_EXIT_DURATION_MS,
  ease: DIALOG_ZOOM_EXIT_EASE,
  originX: 0.5,
  originY: 0.5,
};

export function dialogBackdropMotion(
  closing: boolean,
  preset: DialogMotionPreset = 'default',
): UiMotionSpec {
  if (preset === 'zoom') {
    return closing ? BACKDROP_ZOOM_MOTION_CLOSE : BACKDROP_ZOOM_MOTION_OPEN;
  }
  return closing ? BACKDROP_MOTION_CLOSE : BACKDROP_MOTION_OPEN;
}

export function dialogPanelMotion(
  closing: boolean,
  preset: DialogMotionPreset = 'default',
): UiMotionSpec {
  if (preset === 'zoom') {
    return closing ? PANEL_ZOOM_MOTION_CLOSE : PANEL_ZOOM_MOTION_OPEN;
  }
  return closing ? PANEL_MOTION_CLOSE : PANEL_MOTION_OPEN;
}

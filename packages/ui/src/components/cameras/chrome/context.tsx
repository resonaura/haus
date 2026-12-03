/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { HostPixelSample } from '../../../renderers/host-media.js';
import { Box } from '../../../primitives/elements.js';
import { CameraChromeContrast, type CameraChromeRegion } from './contrast.js';

export const CameraContrastContext = createContext<CameraChromeContrast | undefined>(undefined);
const RegionContext = createContext<CameraChromeRegion | undefined>(undefined);
const noopSubscribe = () => () => undefined;

export function useCameraInk(): 'dark' | 'light' | undefined {
  const controller = useContext(CameraContrastContext);
  const region = useContext(RegionContext);
  return useSyncExternalStore(controller?.subscribe ?? noopSubscribe,
    () => controller && region && controller.hasSample() ? controller.isDark(region) ? 'dark' : 'light' : undefined,
    () => undefined);
}

export function CameraChromeScope({ name, anchor, inset = 24, children }: {
  readonly name: CameraChromeRegion; readonly anchor: 'left' | 'center' | 'right';
  readonly inset?: number; readonly children: ReactNode;
}) {
  const controller = useContext(CameraContrastContext);
  return <RegionContext.Provider value={name}>
    <Box style={{ layout: { display: 'inline-flex' }, pointerEvents: 'auto' }}
      onLayout={size => controller?.setRegion(name, { ...size, anchor, inset })}>{children}</Box>
  </RegionContext.Provider>;
}

export function useCameraSample(source: unknown, fit: 'cover' | 'contain' | 'fill', ambient: boolean, active = true) {
  const controller = useContext(CameraContrastContext);
  const token = useRef(Symbol());
  const options = useRef({ fit, ambient, active });
  options.current = { fit, ambient, active };
  useEffect(() => {
    const current = token.current;
    return () => controller?.clear(current);
  }, [controller, source, active]);
  const sample = useCallback((frame: HostPixelSample | null) => {
    const { fit, ambient, active } = options.current;
    if (!active || !controller) return;
    if (frame) controller.sample(token.current, frame, fit, ambient);
    else controller.clear(token.current);
  }, [controller]);
  return controller && active ? sample : undefined;
}

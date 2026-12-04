/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { HostPixelSample } from '../../../renderers/host-media.js';
import { Box } from '../../../primitives/elements.js';
import {
  CameraChromeContrast,
  type CameraChromeRegion,
  type CameraSurfaceBounds,
} from './contrast.js';

export const CameraContrastContext = createContext<CameraChromeContrast | undefined>(undefined);
const RegionContext = createContext<CameraChromeRegion | undefined>(undefined);
const noopSubscribe = () => () => undefined;

export function useCameraInk(): 'dark' | 'light' | undefined {
  const controller = useContext(CameraContrastContext);
  const region = useContext(RegionContext);
  return useSyncExternalStore(
    controller?.subscribe ?? noopSubscribe,
    () =>
      controller && region && controller.hasSample()
        ? controller.isDark(region)
          ? 'dark'
          : 'light'
        : undefined,
    () => undefined,
  );
}

export function CameraChromeScope({
  name,
  children,
}: {
  readonly name: CameraChromeRegion;
  readonly children: ReactNode;
}) {
  const controller = useContext(CameraContrastContext);
  const measure = useCallback(
    (bounds: CameraSurfaceBounds) => controller?.setRegion(name, bounds),
    [controller, name],
  );
  useEffect(() => () => controller?.removeRegion(name), [controller, name]);
  return (
    <RegionContext.Provider value={name}>
      <Box
        style={{ layout: { display: 'inline-flex' }, pointerEvents: 'auto' }}
        onBoundsChange={controller ? measure : undefined}
      >
        {children}
      </Box>
    </RegionContext.Provider>
  );
}

export function useCameraSample(
  source: unknown,
  fit: 'cover' | 'contain' | 'fill',
  ambient: boolean,
  active = true,
) {
  const controller = useContext(CameraContrastContext);
  const token = useMemo(() => Symbol(), [source, active]);
  const options = useRef({ fit, ambient, active });
  options.current = { fit, ambient, active };
  useEffect(() => {
    return () => controller?.clear(token);
  }, [controller, token]);
  useLayoutEffect(() => {
    controller?.presentation(token, fit, ambient);
  }, [controller, token, fit, ambient]);
  const sample = useCallback(
    (frame: HostPixelSample | null) => {
      const { fit, ambient, active } = options.current;
      if (!active || !controller) return;
      if (frame) controller.sample(token, frame, fit, ambient);
      else controller.clear(token);
    },
    [controller, token],
  );
  const bounds = useCallback(
    (rect: CameraSurfaceBounds) => {
      if (options.current.active) controller?.setPicture(token, rect);
    },
    [controller, token],
  );
  return controller && active ? { sample, bounds } : undefined;
}

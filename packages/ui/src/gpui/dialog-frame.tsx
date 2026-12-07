/* @jsxImportSource @gpuix/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactElement, ReactNode } from 'react';
import { motion, type MotionEase, type MotionStyle, type MotionTargetStyle } from '@gpuix/react';
import { Dialog, DialogBackdrop, DialogPopup, DialogPortal } from '@gpuix/react/dialog';
import type { UiMotionSpec, UiMotionTarget } from '../ir/motion.js';
import type { UiStyleSpec } from '../ir/node.js';
import {
  dialogBackdropMotion,
  dialogPanelMotion,
  type DialogMotionPreset,
} from '../primitives/dialog-motion.js';
import type { RenderContext } from '../renderers/contract.js';
import { styleFor } from './style.js';

function scalarTarget(animate: UiMotionTarget): MotionTargetStyle {
  const out: MotionTargetStyle = {};
  if (typeof animate.opacity === 'number') out.opacity = animate.opacity;
  if (typeof animate.x === 'number') out.x = animate.x;
  if (typeof animate.y === 'number') out.y = animate.y;
  if (typeof animate.scale === 'number') out.scale = animate.scale;
  return out;
}

function initialMotion(initial: UiMotionSpec['initial']): MotionStyle | false | undefined {
  if (initial === undefined || initial === false) return false;
  return {
    ...(initial.opacity !== undefined ? { opacity: initial.opacity } : {}),
    ...(initial.x !== undefined ? { x: initial.x } : {}),
    ...(initial.y !== undefined ? { y: initial.y } : {}),
    ...(initial.scale !== undefined ? { scale: initial.scale } : {}),
  };
}

function transitionFromSpec(spec: UiMotionSpec): {
  readonly duration: number;
  readonly ease?: MotionEase;
} {
  const ease: MotionEase | undefined = Array.isArray(spec.ease)
    ? [spec.ease[0], spec.ease[1], spec.ease[2], spec.ease[3]]
    : (spec.ease as MotionEase | undefined);
  return {
    duration: spec.durationMs / 1000,
    ...(ease ? { ease } : {}),
  };
}

export interface GpuiDialogFrameProps {
  readonly title: string;
  readonly onClose: () => void;
  readonly closing?: boolean;
  readonly motion?: DialogMotionPreset;
  readonly backdrop: UiStyleSpec;
  readonly panel: UiStyleSpec;
  readonly children: ReactNode;
}

/**
 * GPUIX native modal frame with smooth enter/exit animations and click-through-proof
 * backdrop dismissal (closes on completed primary `onClick`, never on `onMouseDown`,
 * keeping full window occlusion active through the exit transition).
 */
export function renderGpuiDialogFrame(
  {
    title,
    onClose,
    closing = false,
    motion: motionPreset,
    backdrop,
    panel,
    children,
  }: GpuiDialogFrameProps,
  context: RenderContext,
): ReactElement {
  const backdropStyle = styleFor(backdrop, context);
  const panelStyle = styleFor(panel, context);
  const reduced = context.viewport.reducedMotion;
  const isCover = panelStyle.height === '100%';
  const preset: DialogMotionPreset = motionPreset ?? (isCover ? 'zoom' : 'default');
  const backdropMotion = dialogBackdropMotion(closing, preset);
  const panelMotion = dialogPanelMotion(closing, preset);
  const backdropBase = {
    position: 'absolute' as const,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    pointerEvents: 'auto' as const,
    backgroundColor: backdropStyle.backgroundColor,
    ...(backdropStyle.backdropBlur !== undefined
      ? { backdropBlur: backdropStyle.backdropBlur }
      : {}),
  };
  const panelInnerStyle = {
    ...panelStyle,
    width: '100%' as const,
    maxWidth: '100%' as const,
    maxHeight: '100%' as const,
    minHeight: 0,
    flexShrink: 1,
    ...(isCover ? { height: '100%' as const } : {}),
    pointerEvents: closing ? ('none' as const) : ('auto' as const),
    transformOrigin: { x: panelMotion.originX ?? 0.5, y: panelMotion.originY ?? 0.5 },
  };
  const popupShellStyle = {
    backgroundColor: 'transparent',
    pointerEvents: 'none' as const,
    display: 'flex' as const,
    flexDirection: 'column' as const,
    ...(panelStyle.width !== undefined ? { width: panelStyle.width } : {}),
    ...(panelStyle.minWidth !== undefined ? { minWidth: panelStyle.minWidth } : {}),
    ...(panelStyle.maxWidth !== undefined ? { maxWidth: panelStyle.maxWidth } : {}),
    ...(panelStyle.height !== undefined ? { height: panelStyle.height } : {}),
    ...(panelStyle.maxHeight !== undefined ? { maxHeight: panelStyle.maxHeight } : {}),
  };
  const handleBackdropClick = () => {
    if (!closing) onClose();
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !closing) onClose();
      }}
    >
      <DialogPortal
        style={{
          paddingTop: backdropStyle.paddingTop,
          paddingRight: backdropStyle.paddingRight,
          paddingBottom: backdropStyle.paddingBottom,
          paddingLeft: backdropStyle.paddingLeft,
          alignItems: backdropStyle.alignItems,
          justifyContent: backdropStyle.justifyContent,
        }}
      >
        {reduced ? (
          <DialogBackdrop
            testId="dialog-backdrop"
            style={backdropBase}
            onClick={handleBackdropClick}
          />
        ) : (
          <motion.div
            testId="dialog-backdrop"
            style={backdropBase}
            initial={initialMotion(backdropMotion.initial)}
            animate={scalarTarget(backdropMotion.animate)}
            transition={transitionFromSpec(backdropMotion)}
            onClick={handleBackdropClick}
          />
        )}
        {reduced ? (
          <DialogPopup testId="dialog-panel" aria-label={title} style={panelStyle}>
            {children}
          </DialogPopup>
        ) : (
          <DialogPopup style={popupShellStyle}>
            <motion.div
              testId="dialog-panel"
              aria-label={title}
              style={panelInnerStyle}
              initial={initialMotion(panelMotion.initial)}
              animate={scalarTarget(panelMotion.animate)}
              transition={transitionFromSpec(panelMotion)}
            >
              {children}
            </motion.div>
          </DialogPopup>
        )}
      </DialogPortal>
    </Dialog>
  );
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type {
  UiMotionEase,
  UiMotionScalarTarget,
  UiMotionSpec,
  UiMotionValue,
} from '../ir/motion.js';
import type { HostBoxProps } from './host.js';
import { BOX_SEMANTIC_TAG, buildDomBoxProps } from './dom-helpers.js';
import { useDomShaderBackdrop, type ResolvedShaderBackdrop } from './shader/index.js';

function easeToCss(ease: UiMotionEase | undefined): string {
  if (!ease) return 'ease';
  if (Array.isArray(ease)) {
    return `cubic-bezier(${ease[0]}, ${ease[1]}, ${ease[2]}, ${ease[3]})`;
  }
  switch (ease) {
    case 'linear':
      return 'linear';
    case 'easeIn':
      return 'ease-in';
    case 'easeOut':
      return 'ease-out';
    case 'easeInOut':
      return 'ease-in-out';
    case 'circIn':
      return 'cubic-bezier(0.55, 0, 1, 0.45)';
    case 'circOut':
      return 'cubic-bezier(0, 0.55, 0.45, 1)';
    case 'circInOut':
      return 'cubic-bezier(0.85, 0, 0.15, 1)';
    case 'backIn':
      return 'cubic-bezier(0.36, 0, 0.66, -0.56)';
    case 'backOut':
      return 'cubic-bezier(0.34, 1.56, 0.64, 1)';
    case 'backInOut':
      return 'cubic-bezier(0.68, -0.6, 0.32, 1.6)';
    default:
      return 'ease';
  }
}

const MASK_VARS = {
  maskFrom: { name: '--haus-mask-from', unit: '%', scale: 100 },
  maskTo: { name: '--haus-mask-to', unit: '%', scale: 100 },
  maskTop: { name: '--haus-mask-top', unit: '', scale: 1 },
  maskRight: { name: '--haus-mask-right', unit: '', scale: 1 },
  maskBottom: { name: '--haus-mask-bottom', unit: '', scale: 1 },
  maskLeft: { name: '--haus-mask-left', unit: '', scale: 1 },
} as const;
const MASK_KEYS = Object.keys(MASK_VARS) as (keyof typeof MASK_VARS)[];

function maskValue(key: keyof typeof MASK_VARS, value: number): string {
  const { unit, scale } = MASK_VARS[key];
  return `${Number((value * scale).toFixed(3))}${unit}`;
}

function finalScalar(value: UiMotionValue | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') return value;
  for (let i = value.length - 1; i >= 0; i--) {
    const item = value[i];
    if (typeof item === 'number') return item;
  }
  return undefined;
}

function resolveTransformString(
  values: {
    readonly x?: number;
    readonly y?: number;
    readonly scale?: number;
    readonly scaleX?: number;
    readonly scaleY?: number;
    readonly rotate?: number;
  },
  baseTransform?: string,
): string | undefined {
  const parts: string[] = [];
  if (values.x !== undefined || values.y !== undefined) {
    parts.push(`translate3d(${values.x ?? 0}px, ${values.y ?? 0}px, 0)`);
  }
  if (values.scale !== undefined) {
    parts.push(`scale(${values.scale})`);
  }
  if (values.scaleX !== undefined) {
    parts.push(`scaleX(${values.scaleX})`);
  }
  if (values.scaleY !== undefined) {
    parts.push(`scaleY(${values.scaleY})`);
  }
  if (values.rotate !== undefined) {
    parts.push(`rotate(${values.rotate}deg)`);
  }
  if (!parts.length) return baseTransform;
  return baseTransform ? `${baseTransform} ${parts.join(' ')}` : parts.join(' ');
}

function scalarSnapshot(animate: UiMotionSpec['animate']): UiMotionScalarTarget {
  return {
    opacity: finalScalar(animate.opacity),
    left: finalScalar(animate.left),
    x: finalScalar(animate.x),
    y: finalScalar(animate.y),
    scale: finalScalar(animate.scale),
    scaleX: finalScalar(animate.scaleX),
    scaleY: finalScalar(animate.scaleY),
    rotate: finalScalar(animate.rotate),
    blur: finalScalar(animate.blur),
    ...Object.fromEntries(MASK_KEYS.map((key) => [key, finalScalar(animate[key])])),
  };
}

function hasKeyframeArray(animate: UiMotionSpec['animate']): boolean {
  return (
    Array.isArray(animate.opacity) ||
    Array.isArray(animate.left) ||
    Array.isArray(animate.x) ||
    Array.isArray(animate.y) ||
    Array.isArray(animate.scale) ||
    Array.isArray(animate.scaleX) ||
    Array.isArray(animate.scaleY) ||
    Array.isArray(animate.rotate) ||
    Array.isArray(animate.blur) ||
    MASK_KEYS.some((key) => Array.isArray(animate[key]))
  );
}

function valueAt(
  value: UiMotionValue | undefined,
  index: number,
  total: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') return value;
  const clamped = Math.min(
    value.length - 1,
    Math.max(0, Math.round((index / Math.max(1, total - 1)) * (value.length - 1))),
  );
  const direct = value[index] ?? value[clamped];
  if (typeof direct === 'number') return direct;
  return finalScalar(value);
}

function buildWaaKeyframes(motion: UiMotionSpec, baseTransform: string | undefined): Keyframe[] {
  const { animate, times } = motion;
  const counts = [
    Array.isArray(animate.opacity) ? animate.opacity.length : 0,
    Array.isArray(animate.left) ? animate.left.length : 0,
    Array.isArray(animate.x) ? animate.x.length : 0,
    Array.isArray(animate.y) ? animate.y.length : 0,
    Array.isArray(animate.scale) ? animate.scale.length : 0,
    Array.isArray(animate.scaleX) ? animate.scaleX.length : 0,
    Array.isArray(animate.scaleY) ? animate.scaleY.length : 0,
    Array.isArray(animate.rotate) ? animate.rotate.length : 0,
    Array.isArray(animate.blur) ? animate.blur.length : 0,
    ...MASK_KEYS.map((key) => {
      const value = animate[key];
      return Array.isArray(value) ? value.length : 0;
    }),
  ];
  const frameCount = Math.max(2, ...counts);
  const frames: Keyframe[] = [];
  for (let i = 0; i < frameCount; i++) {
    const frame: Keyframe = {};
    const opacity = valueAt(animate.opacity, i, frameCount);
    if (opacity !== undefined) frame.opacity = opacity;
    const left = valueAt(animate.left, i, frameCount);
    if (left !== undefined) frame.left = `${left}px`;
    const blur = valueAt(animate.blur, i, frameCount);
    if (blur !== undefined) frame.filter = blur > 0 ? `blur(${blur}px)` : 'blur(0px)';
    for (const key of MASK_KEYS) {
      const value = valueAt(animate[key], i, frameCount);
      if (value !== undefined)
        (frame as Record<string, unknown>)[MASK_VARS[key].name] = maskValue(key, value);
    }
    const transform = resolveTransformString(
      {
        x: valueAt(animate.x, i, frameCount),
        y: valueAt(animate.y, i, frameCount),
        scale: valueAt(animate.scale, i, frameCount),
        scaleX: valueAt(animate.scaleX, i, frameCount),
        scaleY: valueAt(animate.scaleY, i, frameCount),
        rotate: valueAt(animate.rotate, i, frameCount),
      },
      baseTransform,
    );
    if (transform) frame.transform = transform;
    if (times && times[i] !== undefined) frame.offset = times[i];
    frames.push(frame);
  }
  return frames;
}

function applyScalarTransitionCss(
  motion: UiMotionSpec,
  target: React.CSSProperties,
  reducedMotion: boolean,
): React.CSSProperties {
  const scalars = scalarSnapshot(motion.animate);
  const baseTransform = typeof target.transform === 'string' ? target.transform : undefined;
  const transform = resolveTransformString(scalars, baseTransform);
  const next: React.CSSProperties = { ...target };
  if (scalars.opacity !== undefined) next.opacity = scalars.opacity;
  if (scalars.left !== undefined) next.left = `${scalars.left}px`;
  if (transform !== undefined) next.transform = transform;
  if (scalars.blur !== undefined) {
    next.filter = scalars.blur > 0 ? `blur(${scalars.blur}px)` : 'blur(0px)';
  }
  for (const key of MASK_KEYS) {
    const value = scalars[key];
    if (value !== undefined)
      (next as Record<string, unknown>)[MASK_VARS[key].name] = maskValue(key, value);
  }
  if (motion.originX !== undefined || motion.originY !== undefined) {
    next.transformOrigin = `${(motion.originX ?? 0.5) * 100}% ${(motion.originY ?? 0.5) * 100}%`;
  }
  if (!reducedMotion && !hasKeyframeArray(motion.animate) && motion.repeat === undefined) {
    const opacityDur = motion.propertyDurationsMs?.opacity ?? motion.durationMs;
    const transformDur = motion.propertyDurationsMs?.transform ?? motion.durationMs;
    const blurDur = motion.propertyDurationsMs?.blur ?? motion.durationMs;
    const opacityEase = easeToCss(motion.propertyEases?.opacity ?? motion.ease);
    const transformEase = easeToCss(motion.propertyEases?.transform ?? motion.ease);
    const blurEase = easeToCss(motion.propertyEases?.blur ?? motion.ease);
    const transitions = [
      `opacity ${opacityDur}ms ${opacityEase}`,
      `transform ${transformDur}ms ${transformEase}`,
    ];
    if (scalars.left !== undefined) {
      transitions.push(`left ${transformDur}ms ${transformEase}`);
    }
    if (scalars.blur !== undefined) {
      transitions.push(`filter ${blurDur}ms ${blurEase}`);
    }
    const maskDur = motion.propertyDurationsMs?.mask ?? motion.durationMs;
    const maskEase = easeToCss(motion.propertyEases?.mask ?? motion.ease);
    for (const key of MASK_KEYS) {
      if (scalars[key] !== undefined) {
        transitions.push(`${MASK_VARS[key].name} ${maskDur}ms ${maskEase}`);
      }
    }
    if (typeof target.transition === 'string' && target.transition) {
      transitions.unshift(target.transition);
    }
    next.transition = transitions.join(', ');
  }
  return next;
}

function assignRef(ref: React.Ref<unknown> | undefined, node: HTMLElement | null): void {
  if (!ref) return;
  if (typeof ref === 'function') {
    ref(node);
  } else if ('current' in ref) {
    (ref as { current: unknown }).current = node;
  }
}

export function DomMotionBox({
  props,
  motion,
  mergedStyle,
  shaderId,
  shaderBackdrop,
  reducedMotion,
}: {
  readonly props: HostBoxProps;
  readonly motion: UiMotionSpec;
  readonly mergedStyle: React.CSSProperties;
  readonly shaderId?: string;
  readonly shaderBackdrop?: ResolvedShaderBackdrop;
  readonly reducedMotion: boolean;
}): React.ReactElement {
  const elementRef = React.useRef<HTMLElement | null>(null);
  useDomShaderBackdrop(elementRef, shaderBackdrop);
  const motionRef = React.useRef(motion);
  motionRef.current = motion;
  const isKeyframeOrRepeat =
    !reducedMotion && (hasKeyframeArray(motion.animate) || motion.repeat !== undefined);
  const hasMountInitial = !isKeyframeOrRepeat && !reducedMotion && Boolean(motion.initial);
  const [entered, setEntered] = React.useState(() => !hasMountInitial);

  React.useEffect(() => {
    if (entered) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      cancelAnimationFrame(outer);
      if (inner) cancelAnimationFrame(inner);
    };
  }, [entered]);

  const effectiveMotion: UiMotionSpec =
    !entered && motion.initial ? { ...motion, animate: motion.initial } : motion;
  const styled = applyScalarTransitionCss(effectiveMotion, mergedStyle, reducedMotion || !entered);
  const baseTransform =
    typeof mergedStyle.transform === 'string' ? mergedStyle.transform : undefined;

  const keyframeSignature = isKeyframeOrRepeat ? JSON.stringify(motion) : '';
  React.useEffect(() => {
    if (!isKeyframeOrRepeat || reducedMotion || !keyframeSignature) return;
    const activeMotion = motionRef.current;
    const el = elementRef.current;
    if (!el || typeof el.animate !== 'function') return;
    const keyframes = buildWaaKeyframes(activeMotion, baseTransform);
    const iterations =
      activeMotion.repeat === 'Infinity'
        ? Infinity
        : activeMotion.repeat !== undefined
          ? activeMotion.repeat + 1
          : 1;
    const direction =
      activeMotion.repeatType === 'reverse' || activeMotion.repeatType === 'mirror'
        ? 'alternate'
        : 'normal';
    const anim = el.animate(keyframes, {
      duration: Math.max(1, activeMotion.durationMs),
      delay: activeMotion.delayMs ?? 0,
      easing: easeToCss(activeMotion.ease),
      iterations,
      direction,
    });
    return () => {
      anim.cancel();
    };
  }, [keyframeSignature, isKeyframeOrRepeat, reducedMotion, baseTransform]);

  const tag = BOX_SEMANTIC_TAG[props.semantic ?? 'box'];
  const domProps = buildDomBoxProps(props, styled, shaderId);
  domProps.ref = (node: HTMLElement | null) => {
    elementRef.current = node;
    assignRef(props.boxRef, node);
  };
  return tag === 'col'
    ? React.createElement(tag, domProps)
    : React.createElement(tag, domProps, props.children);
}

export function DomLayoutBox({
  props,
  layoutTransition,
  mergedStyle,
  shaderId,
  shaderBackdrop,
  reducedMotion,
}: {
  readonly props: HostBoxProps;
  readonly layoutTransition: string;
  readonly mergedStyle: React.CSSProperties;
  readonly shaderId?: string;
  readonly shaderBackdrop?: ResolvedShaderBackdrop;
  readonly reducedMotion: boolean;
}): React.ReactElement {
  const elementRef = React.useRef<HTMLElement | null>(null);
  useDomShaderBackdrop(elementRef, shaderBackdrop);
  const previousOffsetRef = React.useRef<{ x: number; y: number } | null>(null);
  const previousTokenRef = React.useRef<string>(layoutTransition);
  const animationRef = React.useRef<Animation | null>(null);

  React.useLayoutEffect(() => {
    const el = elementRef.current;
    if (!el) return;
    const nextX = el.offsetLeft;
    const nextY = el.offsetTop;
    const prev = previousOffsetRef.current;
    const tokenChanged = previousTokenRef.current !== layoutTransition;
    previousTokenRef.current = layoutTransition;
    previousOffsetRef.current = { x: nextX, y: nextY };

    if (reducedMotion || typeof el.animate !== 'function') return;
    if (prev && tokenChanged) {
      const dx = prev.x - nextX;
      const dy = prev.y - nextY;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        animationRef.current?.cancel();
        animationRef.current = el.animate(
          [
            { transform: `translate3d(${dx}px, ${dy}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: 320, easing: 'cubic-bezier(0.22, 0.8, 0.22, 1)' },
        );
      }
    }
  }, [layoutTransition, reducedMotion]);

  React.useEffect(
    () => () => {
      animationRef.current?.cancel();
    },
    [],
  );

  const tag = BOX_SEMANTIC_TAG[props.semantic ?? 'box'];
  const domProps = buildDomBoxProps(props, mergedStyle, shaderId);
  domProps.ref = (node: HTMLElement | null) => {
    elementRef.current = node;
    assignRef(props.boxRef, node);
  };
  return tag === 'col'
    ? React.createElement(tag, domProps)
    : React.createElement(tag, domProps, props.children);
}

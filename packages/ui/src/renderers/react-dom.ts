/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import {
  PILL_RADIUS_THRESHOLD,
  type CornerRadius,
  type LayoutStyle,
  type ShadowSpec,
  type TypographyStyle,
} from '../ir/geometry.js';
import { maskToCss, normalizeMaskIR } from '../ir/masks.js';
import type { MaterialIR, RimLightingPass } from '../ir/materials.js';
import { buildBackdropFilterCss, renderSvgShaderDefs, tagForNodeKind } from './dom-helpers.js';
export { renderSvgShaderDefs };
import {
  normalizeMaterialIR,
  resolveStyleForViewport,
  type UiNode,
  type UiStyleSpec,
  type UiTheme,
} from '../ir/node.js';
import {
  resolveColorToCss,
  resolveColorToSrgb,
  resolveLengthToCss,
  type RenderContext,
  type UiRenderer,
} from './contract.js';
import {
  resolveShaderBackdrop,
  supportsSvgBackdropFilter,
  type ResolvedShaderBackdrop,
} from './shader/index.js';

function buildRimLightShadow(rim: RimLightingPass, theme: UiTheme): string {
  const [r, g, b, a] = resolveColorToSrgb(theme.color('materialRim'), theme);
  const effectiveAlpha = Number(Math.max(0, Math.min(1, a * rim.specularIntensity)).toFixed(3));
  return `inset 0px 1px ${Math.max(1, rim.diffuseDepth)}px 0px rgba(${r}, ${g}, ${b}, ${effectiveAlpha})`;
}

function applyLayoutCss(layout: LayoutStyle, target: React.CSSProperties): void {
  if (layout.display) {
    target.display = layout.display;
  } else if (
    layout.gridColumns === undefined &&
    (layout.direction ||
      layout.wrap ||
      layout.alignItems ||
      layout.justifyContent ||
      layout.gap ||
      layout.rowGap ||
      layout.columnGap)
  ) {
    target.display = 'flex';
    // Match GPUI (Taffy) and React Native's column default when Box flex is implicit.
    if (!layout.direction) target.flexDirection = 'column';
  }
  if (layout.direction) target.flexDirection = layout.direction;
  if (layout.wrap) target.flexWrap = layout.wrap;
  if (layout.alignItems) {
    target.alignItems =
      layout.alignItems === 'start'
        ? 'flex-start'
        : layout.alignItems === 'end'
          ? 'flex-end'
          : layout.alignItems;
  }
  if (layout.justifyContent) {
    target.justifyContent =
      layout.justifyContent === 'start'
        ? 'flex-start'
        : layout.justifyContent === 'end'
          ? 'flex-end'
          : layout.justifyContent === 'between'
            ? 'space-between'
            : layout.justifyContent === 'around'
              ? 'space-around'
              : layout.justifyContent === 'evenly'
                ? 'space-evenly'
                : 'center';
  }
  if (layout.gap) target.gap = resolveLengthToCss(layout.gap);
  if (layout.rowGap) target.rowGap = resolveLengthToCss(layout.rowGap);
  if (layout.columnGap) target.columnGap = resolveLengthToCss(layout.columnGap);
  if (layout.gridColumns !== undefined) {
    target.display = 'grid';
    if (typeof layout.gridColumns === 'number') {
      const minTrack = layout.gridMinColumnWidth
        ? resolveLengthToCss(layout.gridMinColumnWidth)
        : '0px';
      target.gridTemplateColumns = `repeat(${layout.gridColumns}, minmax(${minTrack}, 1fr))`;
    } else {
      target.gridTemplateColumns = layout.gridColumns.map((c) => resolveLengthToCss(c)).join(' ');
    }
  }
  if (layout.width) target.width = resolveLengthToCss(layout.width);
  if (layout.minWidth) target.minWidth = resolveLengthToCss(layout.minWidth);
  if (layout.maxWidth) target.maxWidth = resolveLengthToCss(layout.maxWidth);
  if (layout.height) target.height = resolveLengthToCss(layout.height);
  if (layout.minHeight) target.minHeight = resolveLengthToCss(layout.minHeight);
  if (layout.maxHeight) target.maxHeight = resolveLengthToCss(layout.maxHeight);
  if (layout.padding) {
    if (layout.padding.top) target.paddingTop = resolveLengthToCss(layout.padding.top);
    if (layout.padding.right) target.paddingRight = resolveLengthToCss(layout.padding.right);
    if (layout.padding.bottom) target.paddingBottom = resolveLengthToCss(layout.padding.bottom);
    if (layout.padding.left) target.paddingLeft = resolveLengthToCss(layout.padding.left);
  }
  if (layout.margin) {
    if (layout.margin.top) target.marginTop = resolveLengthToCss(layout.margin.top);
    if (layout.margin.right) target.marginRight = resolveLengthToCss(layout.margin.right);
    if (layout.margin.bottom) target.marginBottom = resolveLengthToCss(layout.margin.bottom);
    if (layout.margin.left) target.marginLeft = resolveLengthToCss(layout.margin.left);
  }
  if (layout.position) target.position = layout.position;
  if (layout.inset) {
    if (layout.inset.top) target.top = resolveLengthToCss(layout.inset.top);
    if (layout.inset.right) target.right = resolveLengthToCss(layout.inset.right);
    if (layout.inset.bottom) target.bottom = resolveLengthToCss(layout.inset.bottom);
    if (layout.inset.left) target.left = resolveLengthToCss(layout.inset.left);
  }
  if (layout.zIndex !== undefined) target.zIndex = layout.zIndex;
  if (layout.overflow) target.overflow = layout.overflow;
  if (layout.overflowX) target.overflowX = layout.overflowX;
  if (layout.overflowY) target.overflowY = layout.overflowY;
  if (layout.alignSelf) {
    target.alignSelf =
      layout.alignSelf === 'start'
        ? 'flex-start'
        : layout.alignSelf === 'end'
          ? 'flex-end'
          : layout.alignSelf;
  }
  if (layout.flexGrow !== undefined) target.flexGrow = layout.flexGrow;
  if (layout.flexShrink !== undefined) target.flexShrink = layout.flexShrink;
  if (layout.aspectRatio !== undefined) target.aspectRatio = String(layout.aspectRatio);
  if (layout.contain) target.contain = layout.contain;
}

function applyTypographyCss(
  typography: TypographyStyle,
  theme: UiTheme,
  target: React.CSSProperties,
): void {
  if (typography.fontFamily) {
    target.fontFamily = theme.palette.fontFamilies[typography.fontFamily];
  }
  if (typography.size !== undefined) target.fontSize = `${typography.size}px`;
  if (typography.lineHeight !== undefined) target.lineHeight = typography.lineHeight;
  if (typography.weight !== undefined) target.fontWeight = typography.weight;
  if (typography.letterSpacing !== undefined) {
    target.letterSpacing = `${typography.letterSpacing}em`;
  }
  if (typography.align) target.textAlign = typography.align;
  if (typography.uppercase) target.textTransform = 'uppercase';
  if (typography.color) target.color = resolveColorToCss(typography.color, theme);
  if (typography.whiteSpace) target.whiteSpace = typography.whiteSpace;
  if (typography.truncate) {
    target.whiteSpace = 'nowrap';
    target.overflow = 'hidden';
    target.textOverflow = 'ellipsis';
  }
  if (typography.tabularNums) {
    target.fontVariantNumeric = 'tabular-nums';
  }
}

function applyCornersCss(
  corners: CornerRadius,
  target: React.CSSProperties & Record<string, string | number | undefined>,
): void {
  target.borderTopLeftRadius = `${corners.topLeft}px`;
  target.borderTopRightRadius = `${corners.topRight}px`;
  target.borderBottomRightRadius = `${corners.bottomRight}px`;
  target.borderBottomLeftRadius = `${corners.bottomLeft}px`;
  const maxRadius = Math.max(
    corners.topLeft,
    corners.topRight,
    corners.bottomRight,
    corners.bottomLeft,
  );
  if (corners.shape === 'superellipse' && maxRadius < PILL_RADIUS_THRESHOLD) {
    const exp = corners.exponent ?? 1.4;
    target['--haus-corner-exponent'] = String(exp);
    target['cornerShape'] = `superellipse(${exp})`;
  } else if (corners.shape === 'bevel') {
    target['cornerShape'] = 'bevel';
  } else {
    target['cornerShape'] = 'round';
  }
}

function formatShadowList(shadows: readonly ShadowSpec[], theme: UiTheme): string {
  return shadows
    .map((s) => {
      const prefix = s.inset ? 'inset ' : '';
      return `${prefix}${s.offsetX}px ${s.offsetY}px ${s.blurRadius}px ${s.spreadRadius ?? 0}px ${resolveColorToCss(s.color, theme)}`;
    })
    .join(', ');
}

function applyMaterialCss(
  material: MaterialIR,
  corners: CornerRadius | undefined,
  context: RenderContext,
  extraShadows: string[],
  target: React.CSSProperties & Record<string, string | number | undefined>,
): { readonly shaderId?: string; readonly shaderBackdrop?: ResolvedShaderBackdrop } {
  const { theme, viewport } = context;
  switch (material.kind) {
    case 'solid':
      target.backgroundColor = resolveColorToCss(material.color, theme);
      if (material.blur) {
        target.filter = `blur(${material.blur.radius}px)`;
      }
      return {};
    case 'gradient': {
      const stops = material.stops
        .map((s) => `${resolveColorToCss(s.color, theme)} ${Math.round(s.offset * 100)}%`)
        .join(', ');
      if (material.gradientType === 'radial') {
        if (material.radial) {
          const shape = material.radial.shape ?? 'ellipse';
          const cx = Math.round((material.radial.centerX ?? 0.5) * 100);
          const cy = Math.round((material.radial.centerY ?? 0.5) * 100);
          target.backgroundImage = `radial-gradient(${shape} at ${cx}% ${cy}%, ${stops})`;
        } else {
          target.backgroundImage = `radial-gradient(circle at center, ${stops})`;
        }
      } else {
        target.backgroundImage = `linear-gradient(${material.angleDeg}deg, ${stops})`;
      }
      if (material.blur && material.blur.radius > 0) {
        target.filter = `blur(${material.blur.radius}px)`;
      }
      return {};
    }
    case 'blur':
      if (material.tint) {
        target.backgroundColor = resolveColorToCss(material.tint, theme);
      }
      target.filter = `blur(${material.blur.radius}px)`;
      return {};
    case 'backdrop': {
      const tintColor = material.backdrop.tintColor ?? material.fallbackColor;
      const [r, g, b, a] = resolveColorToSrgb(tintColor, theme);
      const tintOpacity = material.backdrop.tintOpacity;
      const backgroundColor =
        tintOpacity !== undefined && a >= 0.99
          ? `rgba(${r}, ${g}, ${b}, ${Number(Math.max(0, Math.min(1, tintOpacity)).toFixed(3))})`
          : resolveColorToCss(tintColor, theme);
      if (viewport.reducedTransparency) {
        target.backgroundColor = `rgba(${r}, ${g}, ${b}, ${Math.max(a, 0.94)})`;
      } else {
        target.backgroundColor = backgroundColor;
        const bf = buildBackdropFilterCss(material.backdrop);
        target.backdropFilter = bf;
        target.WebkitBackdropFilter = bf;
      }
      if (material.rimLighting) {
        extraShadows.push(buildRimLightShadow(material.rimLighting, theme));
      }
      return {};
    }
    case 'shader': {
      const resolvedShader = resolveShaderBackdrop(material, corners, context);
      if (!resolvedShader) return {};
      if (viewport.reducedTransparency) {
        const tintColor = material.backdrop?.tintColor ?? material.fallbackColor;
        const [r, g, b, a] = resolveColorToSrgb(tintColor, theme);
        target.backgroundColor = `rgba(${r}, ${g}, ${b}, ${Math.max(a, 0.95)})`;
        return { shaderId: resolvedShader.shaderId };
      }
      target.backgroundColor = resolvedShader.fallbackBackgroundColor;
      if (resolvedShader.fallbackBackdropFilter) {
        target.backdropFilter = resolvedShader.fallbackBackdropFilter;
        target.WebkitBackdropFilter = resolvedShader.fallbackBackdropFilter;
      }
      if (
        material.rimLighting &&
        !(resolvedShader.samplesBackdrop && supportsSvgBackdropFilter())
      ) {
        extraShadows.push(buildRimLightShadow(material.rimLighting, theme));
      }
      const primaryPass = material.passes[0];
      if (primaryPass) {
        for (const [uKey, uVal] of Object.entries(primaryPass.uniforms)) {
          if (uVal.type === 'f32') {
            target[`--haus-u-${uKey}`] = String(uVal.value);
          }
        }
      }
      return { shaderId: resolvedShader.shaderId, shaderBackdrop: resolvedShader };
    }
  }
}

/** Converts a `UiStyleSpec` into a concrete `React.CSSProperties` map for a given `RenderContext`. */
export function compileStyleToReactCss(
  rawStyle: UiStyleSpec,
  context: RenderContext,
): {
  readonly style: React.CSSProperties;
  readonly shaderId?: string;
  readonly shaderBackdrop?: ResolvedShaderBackdrop;
} {
  const resolved = resolveStyleForViewport(
    rawStyle,
    context.viewport.width,
    context.theme.palette.breakpoints,
  );
  const css: React.CSSProperties & Record<string, string | number | undefined> = {};
  const shadowParts: string[] = [];

  if (resolved.layout) applyLayoutCss(resolved.layout, css);
  if (resolved.typography) applyTypographyCss(resolved.typography, context.theme, css);
  if (resolved.corners) applyCornersCss(resolved.corners, css);
  if (resolved.border && resolved.border.style !== 'none' && resolved.border.width > 0) {
    css.border = `${resolved.border.width}px ${resolved.border.style ?? 'solid'} ${resolveColorToCss(resolved.border.color, context.theme)}`;
  }
  if (resolved.shadows && resolved.shadows.length > 0) {
    shadowParts.push(formatShadowList(resolved.shadows, context.theme));
  }

  let shaderId: string | undefined;
  let shaderBackdrop: ResolvedShaderBackdrop | undefined;
  const materialIR = normalizeMaterialIR(resolved.material);
  if (materialIR) {
    const res = applyMaterialCss(materialIR, resolved.corners, context, shadowParts, css);
    shaderId = res.shaderId;
    shaderBackdrop = res.shaderBackdrop;
  }

  const maskIR = normalizeMaskIR(resolved.mask);
  const maskCss = maskIR ? maskToCss(maskIR) : undefined;
  if (maskCss) {
    css.maskImage = maskCss.image;
    css.WebkitMaskImage = maskCss.image;
    if (maskCss.composite) {
      css.maskComposite = maskCss.composite;
      css.WebkitMaskComposite = 'source-in';
    }
  }

  if (shadowParts.length > 0) {
    css.boxShadow = shadowParts.join(', ');
  }
  if (resolved.transform) {
    const tParts: string[] = [];
    if (resolved.transform.translateX || resolved.transform.translateY) {
      tParts.push(
        `translate3d(${resolved.transform.translateX ?? 0}px, ${resolved.transform.translateY ?? 0}px, 0)`,
      );
    }
    if (resolved.transform.scale !== undefined && resolved.transform.scale !== 1) {
      tParts.push(`scale(${resolved.transform.scale})`);
    }
    if (resolved.transform.scaleX !== undefined && resolved.transform.scaleX !== 1) {
      tParts.push(`scaleX(${resolved.transform.scaleX})`);
    }
    if (resolved.transform.scaleY !== undefined && resolved.transform.scaleY !== 1) {
      tParts.push(`scaleY(${resolved.transform.scaleY})`);
    }
    if (resolved.transform.rotateDeg) {
      tParts.push(`rotate(${resolved.transform.rotateDeg}deg)`);
    }
    if (tParts.length > 0) css.transform = tParts.join(' ');
    if (resolved.transform.originX !== undefined || resolved.transform.originY !== undefined) {
      css.transformOrigin = `${(resolved.transform.originX ?? 0.5) * 100}% ${(resolved.transform.originY ?? 0.5) * 100}%`;
    }
  }
  if (resolved.opacity !== undefined) css.opacity = resolved.opacity;
  if (resolved.cursor) css.cursor = resolved.cursor;
  if (resolved.pointerEvents) css.pointerEvents = resolved.pointerEvents;
  if (resolved.selectNone) css.userSelect = 'none';
  if (resolved.transitionMs && !context.viewport.reducedMotion) {
    const dur = `${resolved.transitionMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
    css.transition = `background-color ${dur}, border-color ${dur}, color ${dur}, opacity ${dur}, box-shadow ${dur}, transform ${dur}`;
  }

  return {
    style: css,
    ...(shaderId ? { shaderId } : {}),
    ...(shaderBackdrop ? { shaderBackdrop } : {}),
  };
}

/**
 * Pluggable OOP React DOM renderer converting any `UiNode` scene graph into React elements.
 */
export class ReactDomRenderer implements UiRenderer<React.ReactElement> {
  readonly target = 'react-dom' as const;

  render(node: UiNode, context: RenderContext): React.ReactElement {
    const tag = tagForNodeKind(node.kind, node.props.headingLevel);
    const { style, shaderId } = compileStyleToReactCss(node.style, context);

    const domProps: Record<string, unknown> = {
      style,
      'data-haus-kind': node.kind,
    };

    if (node.id) domProps.id = node.id;
    if (node.props.className) domProps.className = node.props.className;
    if (node.props.role) domProps.role = node.props.role;
    if (node.props.ariaLabel) domProps['aria-label'] = node.props.ariaLabel;
    if (node.props.ariaPressed !== undefined) domProps['aria-pressed'] = node.props.ariaPressed;
    if (node.props.testId) domProps['data-testid'] = node.props.testId;
    if (shaderId) domProps['data-haus-shader'] = shaderId;

    if (node.kind === 'button') {
      domProps.type = 'button';
      if (node.props.disabled) domProps.disabled = true;
      if (node.props.selected !== undefined && node.props.role === 'tab') {
        domProps['aria-selected'] = node.props.selected;
      }
      if (node.props.selected !== undefined && node.props.role === 'radio') {
        domProps['aria-checked'] = node.props.selected;
      }
    }
    if (node.kind === 'switch') {
      domProps.role = node.props.role ?? 'switch';
      domProps['aria-checked'] = Boolean(node.props.checked);
      if (node.props.disabled) domProps['aria-disabled'] = true;
    }
    if (node.kind === 'slider') {
      domProps.role = node.props.role ?? 'slider';
      if (node.props.value !== undefined) domProps['aria-valuenow'] = node.props.value;
      if (node.props.min !== undefined) domProps['aria-valuemin'] = node.props.min;
      if (node.props.max !== undefined) domProps['aria-valuemax'] = node.props.max;
      if (node.props.disabled) domProps['aria-disabled'] = true;
    }
    if (node.kind === 'image') {
      domProps.src = node.props.src;
      domProps.alt = node.props.alt ?? '';
      return React.createElement(tag, domProps);
    }
    if (node.kind === 'divider') {
      return React.createElement(tag, domProps);
    }
    if (node.kind === 'input') {
      domProps.value = node.props.value ?? '';
      domProps.placeholder = node.props.placeholder;
      domProps.disabled = node.props.disabled;
      if (node.events.onInput) {
        domProps.onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
          node.events.onInput?.(e.target.value);
        };
      }
      return React.createElement(tag, domProps);
    }
    if (node.kind === 'select') {
      domProps.value = node.props.value ?? '';
      domProps.disabled = node.props.disabled;
      if (node.events.onChange) {
        domProps.onChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
          node.events.onChange?.(e.target.value);
        };
      }
      const optionElements = (node.props.options ?? []).map((opt) =>
        React.createElement('option', { key: opt.value, value: opt.value }, opt.label),
      );
      return React.createElement(tag, domProps, ...optionElements);
    }

    if (node.events.onPress && !node.props.disabled) {
      domProps.onClick = () => {
        node.events.onPress?.();
      };
    }

    const childElements: React.ReactNode[] = [];
    if (node.props.text !== undefined) {
      childElements.push(node.props.text);
    }
    node.children.forEach((child, idx) => {
      const rendered = this.render(child, context);
      childElements.push(React.cloneElement(rendered, { key: child.id ?? `${child.kind}-${idx}` }));
    });

    return React.createElement(tag, domProps, ...childElements);
  }
}

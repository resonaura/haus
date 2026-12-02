/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type { BackdropEffect, ShaderRegistry } from '../ir/materials.js';
import type { UiNodeKind } from '../ir/node.js';
import type {
  HostBoxProps,
  HostBoxSemantic,
  HostDataAttrs,
  HostSurfacePointerEvent,
  HostSurfaceTokens,
  HostTextSemantic,
} from './host.js';

export interface RawPointerEventLike {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly button: number;
  readonly buttons: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly currentTarget: Element;
}

export function wrapSurfacePointerEvent(event: RawPointerEventLike): HostSurfacePointerEvent {
  const target = event.currentTarget;
  const pointerId = event.pointerId;
  const rect = target.getBoundingClientRect();
  return {
    pointerId,
    pointerType: event.pointerType,
    button: event.button,
    buttons: event.buttons,
    clientX: event.clientX,
    clientY: event.clientY,
    rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    setPointerCapture: () => {
      try {
        target.setPointerCapture?.(pointerId);
      } catch {
        // Synthetic or detached pointers may not be active in the browser pointer table.
      }
    },
    hasPointerCapture: () => Boolean(target.hasPointerCapture?.(pointerId)),
    releasePointerCapture: () => {
      try {
        target.releasePointerCapture?.(pointerId);
      } catch {
        // Ignore when pointer capture was already released by pointerup.
      }
    },
  };
}

export const BOX_SEMANTIC_TAG: Readonly<Record<HostBoxSemantic, string>> = {
  box: 'div',
  section: 'section',
  header: 'header',
  footer: 'footer',
  main: 'main',
  aside: 'aside',
  nav: 'nav',
  article: 'article',
  list: 'ul',
  'ordered-list': 'ol',
  listitem: 'li',
  dl: 'dl',
  dt: 'dt',
  dd: 'dd',
  fieldset: 'fieldset',
  legend: 'legend',
  table: 'table',
  colgroup: 'colgroup',
  col: 'col',
  thead: 'thead',
  tbody: 'tbody',
  tr: 'tr',
  th: 'th',
  td: 'td',
};

export const TEXT_SEMANTIC_TAG: Readonly<Record<HostTextSemantic, string>> = {
  span: 'span',
  p: 'p',
  strong: 'strong',
  small: 'small',
  em: 'em',
  label: 'label',
  swatch: 'i',
  kbd: 'kbd',
  time: 'time',
  output: 'output',
  bold: 'b',
  break: 'br',
};

export function mergeSurfaceStyle(
  base: React.CSSProperties,
  tokens?: HostSurfaceTokens,
): React.CSSProperties {
  if (!tokens) return base;
  const merged: Record<string, string | number | undefined> = {
    ...(base as Record<string, string | number | undefined>),
  };
  for (const [key, value] of Object.entries(tokens)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as React.CSSProperties;
}

export function collectDataAttrs(attrs?: HostDataAttrs): Record<string, string> {
  if (!attrs) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    const attrName = key.startsWith('data-') ? key : `data-${key}`;
    result[attrName] = value === true ? '' : value;
  }
  return result;
}

export function buildDomBoxProps(
  props: HostBoxProps,
  mergedStyle: React.CSSProperties,
  shaderId?: string,
): Record<string, unknown> {
  const dataProps = collectDataAttrs(props.dataAttrs);
  return {
    ref: props.boxRef as React.Ref<HTMLElement> | undefined,
    id: props.id,
    className: props.className,
    style: mergedStyle,
    role: props.role,
    title: props.title,
    tabIndex: props.tabIndex,
    hidden: props.hidden,
    inert: props.inert,
    disabled: props.disabled,
    draggable: props.draggable,
    'aria-label': props.ariaLabel,
    'aria-labelledby': props.ariaLabelledBy,
    'aria-describedby': props.ariaDescribedBy,
    'aria-modal': props.ariaModal,
    'aria-hidden': props.ariaHidden,
    'aria-busy': props.ariaBusy,
    'aria-selected': props.ariaSelected,
    'aria-expanded': props.ariaExpanded,
    'aria-level': props.ariaLevel,
    'aria-live': props.ariaLive,
    'aria-sort': props.ariaSort,
    'aria-keyshortcuts': props.ariaKeyShortcuts,
    'aria-valuemin': props.ariaValueMin,
    'aria-valuemax': props.ariaValueMax,
    'aria-valuenow': props.ariaValueNow,
    'data-haus-kind': props.dataKind ?? 'box',
    'data-haus-shader': shaderId,
    ...dataProps,
    onClick:
      props.onPress || props.onBackdropPress || props.stopPropagation
        ? (event: React.MouseEvent<HTMLElement>) => {
            if (props.stopPropagation) event.stopPropagation();
            props.onPress?.();
            if (props.onBackdropPress && event.target === event.currentTarget) {
              const startedInside = event.currentTarget.dataset.hausBd === '0';
              delete event.currentTarget.dataset.hausBd;
              if (!startedInside) {
                event.stopPropagation();
                props.onBackdropPress();
              }
            }
          }
        : undefined,
    onPointerDown:
      props.onPointerDownEvent || props.onPointerDown || props.onBackdropPress
        ? (event: React.PointerEvent<HTMLElement>) => {
            const targetEl = event.currentTarget;
            if (props.onBackdropPress) {
              targetEl.dataset.hausBd = event.target === targetEl ? '1' : '0';
            }
            props.onPointerDown?.();
            if (props.onPointerDownEvent) {
              const activeId = event.pointerId;
              if (
                typeof window !== 'undefined' &&
                (props.onPointerMoveEvent || props.onPointerUpEvent || props.onPointerCancel)
              ) {
                const onMove = (ev: PointerEvent) => {
                  if (ev.pointerId !== activeId) return;
                  props.onPointerMoveEvent?.(
                    wrapSurfacePointerEvent({
                      pointerId: ev.pointerId,
                      pointerType: ev.pointerType,
                      button: ev.button,
                      buttons: ev.buttons,
                      clientX: ev.clientX,
                      clientY: ev.clientY,
                      currentTarget: targetEl,
                    }),
                  );
                };
                const onUp = (ev: PointerEvent) => {
                  if (ev.pointerId !== activeId) return;
                  detach();
                  props.onPointerUpEvent?.(
                    wrapSurfacePointerEvent({
                      pointerId: ev.pointerId,
                      pointerType: ev.pointerType,
                      button: ev.button,
                      buttons: ev.buttons,
                      clientX: ev.clientX,
                      clientY: ev.clientY,
                      currentTarget: targetEl,
                    }),
                  );
                };
                const onCancel = (ev: PointerEvent) => {
                  if (ev.pointerId !== activeId) return;
                  detach();
                  props.onPointerCancel?.();
                };
                const detach = () => {
                  window.removeEventListener('pointermove', onMove);
                  window.removeEventListener('pointerup', onUp);
                  window.removeEventListener('pointercancel', onCancel);
                };
                window.addEventListener('pointermove', onMove, { passive: true });
                window.addEventListener('pointerup', onUp, { passive: true });
                window.addEventListener('pointercancel', onCancel, { passive: true });
              }
              props.onPointerDownEvent(wrapSurfacePointerEvent(event));
            }
          }
        : undefined,
    onScroll: props.onScroll
      ? (event: React.UIEvent<HTMLElement>) =>
          props.onScroll?.({
            scrollLeft: event.currentTarget.scrollLeft,
            scrollTop: event.currentTarget.scrollTop,
          })
      : undefined,
    onTouchStart: props.onTouchStart
      ? (event: React.TouchEvent<HTMLElement>) => {
          const target = event.currentTarget;
          props.onTouchStart?.({
            currentTarget: {
              scrollTo: (options) => target.scrollTo(options),
              setChildStyleProperty: (name, value) => {
                const first = target.firstElementChild;
                if (first instanceof HTMLElement) first.style.setProperty(name, value);
              },
            },
          });
        }
      : undefined,
    onTouchMove: props.onTouchMove,
    onPointerDownCapture: props.onPointerDownCapture
      ? (event: React.PointerEvent<HTMLElement>) => {
          const current = event.currentTarget;
          props.onPointerDownCapture?.({
            target: event.target,
            currentTarget: {
              contains: (node: unknown) => node instanceof Node && current.contains(node),
            },
            stopPropagation: () => event.stopPropagation(),
          });
        }
      : undefined,
    onContextMenu:
      props.onContextMenu || props.onSecondaryPress
        ? (event: React.MouseEvent<HTMLElement>) => {
            props.onContextMenu?.(event);
            if (props.onSecondaryPress && !event.defaultPrevented) {
              event.preventDefault();
              props.onSecondaryPress();
            }
          }
        : undefined,
    onDragStart: props.onDragStart,
    onDragOver: props.onDragOver,
    onDragEnd: props.onDragEnd,
    onDrop: props.onDrop,
    onKeyDown: props.onKeyDown
      ? (event: React.KeyboardEvent<HTMLElement>) => {
          props.onKeyDown?.({
            key: event.key,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            target: event.target,
            currentTarget: event.currentTarget,
            preventDefault: () => event.preventDefault(),
            stopPropagation: () => event.stopPropagation(),
          });
        }
      : undefined,
    onFocusCapture: props.onFocusCapture,
    onBlurCapture: props.onBlurCapture
      ? (event: React.FocusEvent<HTMLElement>) => {
          const current = event.currentTarget;
          props.onBlurCapture?.({
            currentTarget: {
              contains: (node: unknown) => node instanceof Node && current.contains(node),
            },
            relatedTarget: event.relatedTarget,
          });
        }
      : undefined,
    onDragStartCapture: props.onDragStartCapture,
    onDragEndCapture: props.onDragEndCapture,
    onMouseEnter: props.onPointerEnter,
    onMouseLeave: props.onPointerLeave,
  };
}

export function tagForNodeKind(kind: UiNodeKind, headingLevel?: 1 | 2 | 3 | 4): string {
  switch (kind) {
    case 'button':
      return 'button';
    case 'text':
    case 'badge':
      return 'span';
    case 'heading':
      return `h${headingLevel ?? 3}`;
    case 'image':
      return 'img';
    case 'input':
      return 'input';
    case 'select':
      return 'select';
    case 'divider':
      return 'hr';
    case 'modal':
      return 'section';
    default:
      return 'div';
  }
}

export function buildBackdropFilterCss(effect: BackdropEffect, svgFilterId?: string): string {
  const parts: string[] = [];
  if (svgFilterId) parts.push(`url(#svg-${svgFilterId})`);
  if (effect.blurRadius > 0) parts.push(`blur(${effect.blurRadius}px)`);
  if (effect.saturation !== undefined && effect.saturation !== 1) {
    parts.push(`saturate(${Math.round(effect.saturation * 100)}%)`);
  }
  if (effect.brightness !== undefined && effect.brightness !== 1) {
    parts.push(`brightness(${Math.round(effect.brightness * 100)}%)`);
  }
  if (effect.contrast !== undefined && effect.contrast !== 1) {
    parts.push(`contrast(${Math.round(effect.contrast * 100)}%)`);
  }
  return parts.join(' ');
}

/**
 * Renders procedural SVG refraction/dispersion filter definitions registered in `ShaderRegistry`
 * so `LiquidGlassMaterial` and custom shaders can apply hardware-accelerated backdrop refraction.
 */
export function renderSvgShaderDefs(shaderRegistry: ShaderRegistry): React.ReactElement | null {
  const shadersWithSvg = shaderRegistry.list().filter((s) => Boolean(s.targets.svgFilter));
  if (shadersWithSvg.length === 0) return null;

  return React.createElement(
    'svg',
    {
      'aria-hidden': 'true',
      style: {
        position: 'absolute',
        width: 0,
        height: 0,
        pointerEvents: 'none',
        overflow: 'hidden',
      },
    },
    React.createElement(
      'defs',
      null,
      shadersWithSvg.map((shader) => {
        const scale = shader.targets.svgFilter?.refractionStrength ?? 12;
        return React.createElement(
          'filter',
          {
            key: shader.id,
            id: `svg-${shader.id}`,
            x: '-10%',
            y: '-10%',
            width: '120%',
            height: '120%',
            colorInterpolationFilters: 'sRGB',
          },
          React.createElement('feTurbulence', {
            type: 'fractalNoise',
            baseFrequency: '0.008 0.012',
            numOctaves: 1,
            seed: 7,
            result: 'noise',
          }),
          React.createElement('feDisplacementMap', {
            in: 'SourceGraphic',
            in2: 'noise',
            scale,
            xChannelSelector: 'R',
            yChannelSelector: 'G',
          }),
        );
      }),
    ),
  );
}

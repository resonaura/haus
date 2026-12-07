/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  createDefaultCanvas2dState,
  escapeXml,
  fmt,
  parseFontPx,
  parseFontWeight,
  type Canvas2dDrawState,
  type CanvasGradientLike,
} from './svg-helpers.js';
import type { ReactNativeCanvasRect } from './webgl-canvas.js';

export type { CanvasGradientLike } from './svg-helpers.js';

/**
 * Vector-backed HTML5 Canvas 2D context for React Native.
 * Records standard 2D drawing commands and flushes them into crisp SVG markup rendered via `SvgXml`.
 */
export class ReactNativeCanvas2dContext {
  private readonly stack: Canvas2dDrawState[] = [];
  private state: Canvas2dDrawState = createDefaultCanvas2dState();
  private pathParts: string[] = [];
  private shapes: string[] = [];
  private defs: string[] = [];
  private nextGradId = 1;

  constructor(
    readonly canvas: ReactNativeCanvas2dElement,
    private readonly onMutate: () => void,
  ) {}

  get fillStyle(): string | CanvasGradientLike {
    return this.state.fillStyle;
  }
  set fillStyle(v: string | CanvasGradientLike) {
    this.state.fillStyle = v;
  }

  get strokeStyle(): string | CanvasGradientLike {
    return this.state.strokeStyle;
  }
  set strokeStyle(v: string | CanvasGradientLike) {
    this.state.strokeStyle = v;
  }

  get lineWidth(): number {
    return this.state.lineWidth;
  }
  set lineWidth(v: number) {
    this.state.lineWidth = v;
  }

  get lineCap(): Canvas2dDrawState['lineCap'] {
    return this.state.lineCap;
  }
  set lineCap(v: Canvas2dDrawState['lineCap']) {
    this.state.lineCap = v;
  }

  get lineJoin(): Canvas2dDrawState['lineJoin'] {
    return this.state.lineJoin;
  }
  set lineJoin(v: Canvas2dDrawState['lineJoin']) {
    this.state.lineJoin = v;
  }

  get globalAlpha(): number {
    return this.state.globalAlpha;
  }
  set globalAlpha(v: number) {
    this.state.globalAlpha = Math.max(0, Math.min(1, v));
  }

  get font(): string {
    return this.state.font;
  }
  set font(v: string) {
    this.state.font = v;
  }

  get textAlign(): Canvas2dDrawState['textAlign'] {
    return this.state.textAlign;
  }
  set textAlign(v: Canvas2dDrawState['textAlign']) {
    this.state.textAlign = v;
  }

  get textBaseline(): Canvas2dDrawState['textBaseline'] {
    return this.state.textBaseline;
  }
  set textBaseline(v: Canvas2dDrawState['textBaseline']) {
    this.state.textBaseline = v;
  }

  save(): void {
    this.stack.push({ ...this.state, lineDash: [...this.state.lineDash] });
  }

  restore(): void {
    const prev = this.stack.pop();
    if (prev) this.state = prev;
  }

  translate(x: number, y: number): void {
    this.state.transform = `${this.state.transform} translate(${fmt(x)} ${fmt(y)})`.trim();
  }

  scale(x: number, y: number): void {
    this.state.transform = `${this.state.transform} scale(${fmt(x)} ${fmt(y)})`.trim();
  }

  rotate(radians: number): void {
    this.state.transform =
      `${this.state.transform} rotate(${fmt((radians * 180) / Math.PI)})`.trim();
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.state.transform = `matrix(${fmt(a)} ${fmt(b)} ${fmt(c)} ${fmt(d)} ${fmt(e)} ${fmt(f)})`;
  }

  resetTransform(): void {
    this.state.transform = '';
  }

  setLineDash(segments: readonly number[]): void {
    this.state.lineDash = [...segments];
  }

  getLineDash(): number[] {
    return [...this.state.lineDash];
  }

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike {
    const id = `haus-rn-g-${this.nextGradId++}`;
    const stops: Array<{ readonly offset: number; readonly color: string }> = [];
    const grad: CanvasGradientLike = {
      id,
      x0,
      y0,
      x1,
      y1,
      stops,
      addColorStop: (offset: number, color: string) => {
        stops.push({ offset: Math.max(0, Math.min(1, offset)), color });
      },
    };
    return grad;
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    if (x <= 0 && y <= 0 && w >= this.canvas.width && h >= this.canvas.height) {
      this.shapes = [];
      this.defs = [];
    }
    this.onMutate();
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const paint = this.resolvePaint(this.state.fillStyle);
    this.shapes.push(
      `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" fill="${paint}"${this.commonAttrs()} />`,
    );
    this.onMutate();
  }

  strokeRect(x: number, y: number, w: number, h: number): void {
    const paint = this.resolvePaint(this.state.strokeStyle);
    this.shapes.push(
      `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" fill="none" stroke="${paint}"${this.strokeAttrs()}${this.commonAttrs()} />`,
    );
    this.onMutate();
  }

  beginPath(): void {
    this.pathParts = [];
  }

  closePath(): void {
    this.pathParts.push('Z');
  }

  moveTo(x: number, y: number): void {
    this.pathParts.push(`M${fmt(x)} ${fmt(y)}`);
  }

  lineTo(x: number, y: number): void {
    this.pathParts.push(`L${fmt(x)} ${fmt(y)}`);
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.pathParts.push(`Q${fmt(cpx)} ${fmt(cpy)} ${fmt(x)} ${fmt(y)}`);
  }

  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void {
    this.pathParts.push(`C${fmt(cp1x)} ${fmt(cp1y)} ${fmt(cp2x)} ${fmt(cp2y)} ${fmt(x)} ${fmt(y)}`);
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }

  roundRect(x: number, y: number, w: number, h: number, radii = 0): void {
    const r = Math.max(0, Math.min(radii, Math.abs(w) / 2, Math.abs(h) / 2));
    if (r <= 0) {
      this.rect(x, y, w, h);
      return;
    }
    this.moveTo(x + r, y);
    this.lineTo(x + w - r, y);
    this.quadraticCurveTo(x + w, y, x + w, y + r);
    this.lineTo(x + w, y + h - r);
    this.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    this.lineTo(x + r, y + h);
    this.quadraticCurveTo(x, y + h, x, y + h - r);
    this.lineTo(x, y + r);
    this.quadraticCurveTo(x, y, x + r, y);
    this.closePath();
  }

  arc(cx: number, cy: number, r: number, startAngle: number, endAngle: number, ccw = false): void {
    const sweep = ccw ? startAngle - endAngle : endAngle - startAngle;
    if (Math.abs(sweep) >= Math.PI * 2 - 1e-4) {
      this.pathParts.push(
        `M${fmt(cx - r)} ${fmt(cy)} A${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(cx + r)} ${fmt(cy)} A${fmt(r)} ${fmt(r)} 0 1 0 ${fmt(cx - r)} ${fmt(cy)}`,
      );
      return;
    }
    const sx = cx + Math.cos(startAngle) * r;
    const sy = cy + Math.sin(startAngle) * r;
    const ex = cx + Math.cos(endAngle) * r;
    const ey = cy + Math.sin(endAngle) * r;
    const largeArc = Math.abs(sweep) > Math.PI ? 1 : 0;
    const sweepFlag = ccw ? 0 : 1;
    const cmd = this.pathParts.length === 0 ? 'M' : 'L';
    this.pathParts.push(
      `${cmd}${fmt(sx)} ${fmt(sy)} A${fmt(r)} ${fmt(r)} 0 ${largeArc} ${sweepFlag} ${fmt(ex)} ${fmt(ey)}`,
    );
  }

  fill(): void {
    if (this.pathParts.length === 0) return;
    const paint = this.resolvePaint(this.state.fillStyle);
    this.shapes.push(
      `<path d="${this.pathParts.join(' ')}" fill="${paint}"${this.commonAttrs()} />`,
    );
    this.onMutate();
  }

  stroke(): void {
    if (this.pathParts.length === 0) return;
    const paint = this.resolvePaint(this.state.strokeStyle);
    this.shapes.push(
      `<path d="${this.pathParts.join(' ')}" fill="none" stroke="${paint}"${this.strokeAttrs()}${this.commonAttrs()} />`,
    );
    this.onMutate();
  }

  fillText(text: string, x: number, y: number): void {
    const paint = this.resolvePaint(this.state.fillStyle);
    const size = parseFontPx(this.state.font);
    const weight = parseFontWeight(this.state.font);
    const anchor =
      this.state.textAlign === 'center'
        ? 'middle'
        : this.state.textAlign === 'right' || this.state.textAlign === 'end'
          ? 'end'
          : 'start';
    const dy =
      this.state.textBaseline === 'top' || this.state.textBaseline === 'hanging'
        ? size * 0.82
        : this.state.textBaseline === 'middle'
          ? size * 0.35
          : 0;
    this.shapes.push(
      `<text x="${fmt(x)}" y="${fmt(y + dy)}" fill="${paint}" font-size="${fmt(size)}"${weight ? ` font-weight="${weight}"` : ''} text-anchor="${anchor}"${this.commonAttrs()}>${escapeXml(text)}</text>`,
    );
    this.onMutate();
  }

  strokeText(text: string, x: number, y: number): void {
    const paint = this.resolvePaint(this.state.strokeStyle);
    const size = parseFontPx(this.state.font);
    this.shapes.push(
      `<text x="${fmt(x)}" y="${fmt(y)}" fill="none" stroke="${paint}" font-size="${fmt(size)}"${this.strokeAttrs()}${this.commonAttrs()}>${escapeXml(text)}</text>`,
    );
    this.onMutate();
  }

  measureText(text: string): { readonly width: number } {
    return { width: text.length * parseFontPx(this.state.font) * 0.56 };
  }

  toSvgMarkup(): string {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const defsBlock = this.defs.length > 0 ? `<defs>${this.defs.join('')}</defs>` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmt(w)} ${fmt(h)}" width="100%" height="100%">${defsBlock}${this.shapes.join('')}</svg>`;
  }

  private resolvePaint(style: string | CanvasGradientLike): string {
    if (typeof style === 'string') return escapeXml(style);
    const stopsXml = style.stops
      .map((s) => `<stop offset="${fmt(s.offset * 100)}%" stop-color="${escapeXml(s.color)}" />`)
      .join('');
    this.defs.push(
      `<linearGradient id="${style.id}" gradientUnits="userSpaceOnUse" x1="${fmt(style.x0)}" y1="${fmt(style.y0)}" x2="${fmt(style.x1)}" y2="${fmt(style.y1)}">${stopsXml}</linearGradient>`,
    );
    return `url(#${style.id})`;
  }

  private strokeAttrs(): string {
    const dash =
      this.state.lineDash.length > 0
        ? ` stroke-dasharray="${this.state.lineDash.map(fmt).join(' ')}"`
        : '';
    return ` stroke-width="${fmt(this.state.lineWidth)}" stroke-linecap="${this.state.lineCap}" stroke-linejoin="${this.state.lineJoin}"${dash}`;
  }

  private commonAttrs(): string {
    const alpha = this.state.globalAlpha < 1 ? ` opacity="${fmt(this.state.globalAlpha)}"` : '';
    const tf = this.state.transform ? ` transform="${this.state.transform}"` : '';
    return `${alpha}${tf}`;
  }
}

type Listener = (event: Record<string, unknown>) => void;

export class ReactNativeCanvas2dElement {
  readonly tagName = 'CANVAS';
  readonly nodeName = 'CANVAS';
  readonly style: Record<string, string> = { width: '', height: '', display: 'block' };

  private _width: number;
  private _height: number;
  private layoutRect: ReactNativeCanvasRect;
  private ctx2d: ReactNativeCanvas2dContext | null = null;
  private readonly listeners = new Map<string, Set<Listener>>();
  private flushScheduled = false;
  private disposed = false;

  constructor(
    width: number,
    height: number,
    private readonly onSvgFrame: (svgXml: string) => void,
  ) {
    this._width = Math.max(1, Math.round(width || 300));
    this._height = Math.max(1, Math.round(height || 150));
    this.layoutRect = {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: this._width,
      bottom: this._height,
      width: this._width,
      height: this._height,
    };
  }

  get width(): number {
    return this._width;
  }
  set width(value: number) {
    this._width = Math.max(1, Math.round(Number(value) || 1));
  }

  get height(): number {
    return this._height;
  }
  set height(value: number) {
    this._height = Math.max(1, Math.round(Number(value) || 1));
  }

  get clientWidth(): number {
    return this.layoutRect.width || this._width;
  }
  get clientHeight(): number {
    return this.layoutRect.height || this._height;
  }

  getContext(contextId: string): ReactNativeCanvas2dContext | null {
    if (this.disposed || contextId !== '2d') return null;
    if (!this.ctx2d) {
      this.ctx2d = new ReactNativeCanvas2dContext(this, () => this.scheduleFlush());
    }
    return this.ctx2d;
  }

  getBoundingClientRect(): ReactNativeCanvasRect {
    return this.layoutRect;
  }

  setLayoutBounds(x: number, y: number, width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.layoutRect = { x, y, left: x, top: y, right: x + w, bottom: y + h, width: w, height: h };
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Record<string, unknown> & { readonly type: string }): boolean {
    const set = this.listeners.get(event.type);
    if (!set) return true;
    for (const fn of set) fn(event);
    return true;
  }

  present(): void {
    if (this.disposed || !this.ctx2d) return;
    this.onSvgFrame(this.ctx2d.toSvgMarkup());
  }

  flush(): void {
    this.present();
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }

  private scheduleFlush(): void {
    if (this.disposed || this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      this.present();
    });
  }
}

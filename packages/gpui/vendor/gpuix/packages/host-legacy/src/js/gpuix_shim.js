/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

(() => {
  const g = globalThis;
  const gp = g.__hausGpuix;
  const cv = g.__hausCanvas;
  const fsN = g.__hausFs;

  const rendererCallbacks = new Map();
  const notifCallbacks = new Map();
  const promptPending = new Map();
  let nextPromptId = 1;

  g.__hausDispatchGpuixEvent = (rendererId, payloadJson) => {
    const cb = rendererCallbacks.get(rendererId);
    if (cb) cb(null, JSON.parse(payloadJson));
  };
  g.__hausDispatchNotificationResponse = (rendererId, responseJson) => {
    const cb = notifCallbacks.get(rendererId);
    if (cb) cb(JSON.parse(responseJson));
  };
  g.__hausResolvePathPrompt = (requestId, ok, payloadJson) => {
    const entry = promptPending.get(requestId);
    if (!entry) return;
    promptPending.delete(requestId);
    if (ok) entry.resolve(JSON.parse(payloadJson));
    else entry.reject(new Error(payloadJson));
  };

  const callJson = (id, method, arg) => {
    const raw = gp.call(id, method, arg === undefined ? '' : JSON.stringify(arg));
    return raw ? JSON.parse(raw) : undefined;
  };
  const toU8 = (buf) => {
    if (buf instanceof Uint8Array) return buf;
    if (ArrayBuffer.isView(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    return Buffer.from(buf);
  };

  class GpuixRenderer {
    constructor(eventCallback) {
      this._id = gp.create(typeof eventCallback === 'function');
      if (typeof eventCallback === 'function') rendererCallbacks.set(this._id, eventCallback);
    }
    init(options) { callJson(this._id, 'init', options ?? null); }
    applyBatch(json) { return gp.applyBatch(this._id, String(json)); }
    tick() { return Boolean(gp.tick(this._id)); }
    isInitialized() { return Boolean(callJson(this._id, 'isInitialized')); }
    requiresTick() { return Boolean(callJson(this._id, 'requiresTick')); }
    // On legacy Windows the GPUI UI thread owns its Win32 message loop; reporting
    // frameWake=true drops startFrameLoop polling from 125Hz (8ms) to 10Hz (100ms),
    // freeing emulated single-core CPU cycles for rendering.
    setFrameWakeCallback() { return true; }
    getWindowSize(forceRender) { return callJson(this._id, 'getWindowSize', forceRender ?? null); }
    isWindowActive() { return Boolean(callJson(this._id, 'isWindowActive')); }
    isWindowFullscreen() { return Boolean(callJson(this._id, 'isWindowFullscreen')); }
    isWindowMaximized() { return Boolean(callJson(this._id, 'isWindowMaximized')); }
    getWindowInsets() { return callJson(this._id, 'getWindowInsets'); }
    activateWindow() { callJson(this._id, 'activateWindow'); }
    minimizeWindow() { callJson(this._id, 'minimizeWindow'); }
    zoomWindow() { callJson(this._id, 'zoomWindow'); }
    toggleFullscreen() { callJson(this._id, 'toggleFullscreen'); }
    setWindowTitle(title) { callJson(this._id, 'setWindowTitle', String(title)); }
    notify(options) { callJson(this._id, 'notify', options); }
    dismissNotification(tag) { callJson(this._id, 'dismissNotification', String(tag)); }
    setAppIdentity(identifier, name) { callJson(this._id, 'setAppIdentity', { identifier, name }); }
    onNotificationResponse(cb) { notifCallbacks.set(this._id, cb); callJson(this._id, 'onNotificationResponse'); }
    writeToClipboard(text) { callJson(this._id, 'writeToClipboard', String(text)); }
    readFromClipboard() { return callJson(this._id, 'readFromClipboard'); }
    promptForPaths(options) {
      const requestId = nextPromptId++;
      return new Promise((resolve, reject) => {
        promptPending.set(requestId, { resolve, reject });
        callJson(this._id, 'promptForPaths', { requestId, options: options ?? null });
      });
    }
    focusElement(id) { callJson(this._id, 'focusElement', Number(id)); }
    focusNext() { callJson(this._id, 'focusNext'); }
    focusPrevious() { callJson(this._id, 'focusPrevious'); }
    getFocusedElementId() { return callJson(this._id, 'getFocusedElementId'); }
    focusNextWithin(id) { callJson(this._id, 'focusNextWithin', Number(id)); }
    focusPreviousWithin(id) { callJson(this._id, 'focusPreviousWithin', Number(id)); }
    setWindowKeyEvents(keyDown, keyUp, eventId) { callJson(this._id, 'setWindowKeyEvents', { keyDown: Boolean(keyDown), keyUp: Boolean(keyUp), eventId: Number(eventId) }); }
    blur() { callJson(this._id, 'blur'); }
    setWindowSelectionChange(enabled, eventId) { callJson(this._id, 'setWindowSelectionChange', { enabled: Boolean(enabled), eventId: Number(eventId) }); }
    getSelectedText() { return callJson(this._id, 'getSelectedText'); }
    clearSelection() { callJson(this._id, 'clearSelection'); }
    scrollTo(elementId, x, y) { callJson(this._id, 'scrollTo', { elementId: Number(elementId), x: Number(x), y: Number(y) }); }
    scrollToItem(elementId, index, offsetInItem) { callJson(this._id, 'scrollToItem', { elementId: Number(elementId), index: Number(index), offsetInItem: offsetInItem ?? null }); }
    scrollIntoView(elementId) { callJson(this._id, 'scrollIntoView', Number(elementId)); }
    getListScrollTop(elementId) { return callJson(this._id, 'getListScrollTop', Number(elementId)); }
    getScrollOffset(elementId) { return callJson(this._id, 'getScrollOffset', Number(elementId)); }
    getScrollState(scrollId) { return callJson(this._id, 'getScrollState', String(scrollId)); }
    scrollToId(scrollId, x, y) { return Boolean(callJson(this._id, 'scrollToId', { scrollId: String(scrollId), x: Number(x), y: Number(y) })); }
    setMotionValue(id, value) { callJson(this._id, 'setMotionValue', { id: String(id), value: Number(value) }); }
    getMotionValue(id) { return callJson(this._id, 'getMotionValue', String(id)); }
    animateMotionValue(id, specJson) { callJson(this._id, 'animateMotionValue', { id: String(id), specJson: String(specJson) }); }
    configureMotionValue(id, configJson) { callJson(this._id, 'configureMotionValue', { id: String(id), configJson: String(configJson) }); }
    setDebugFrameOverlay(mode) { return callJson(this._id, 'setDebugFrameOverlay', String(mode)); }
    cycleDebugFrameOverlay() { return callJson(this._id, 'cycleDebugFrameOverlay'); }
    getDebugFrameOverlay() { return callJson(this._id, 'getDebugFrameOverlay'); }
    resetDebugFrameOverlayStats() { callJson(this._id, 'resetDebugFrameOverlayStats'); }
    getDebugFrameOverlayStats() { return callJson(this._id, 'getDebugFrameOverlayStats'); }
    getPerfMetrics() { return callJson(this._id, 'getPerfMetrics'); }
    resetPerfMetrics() { callJson(this._id, 'resetPerfMetrics'); }
    setIncrementalRendering(enabled) { return Boolean(callJson(this._id, 'setIncrementalRendering', enabled ?? null)); }
    isIncrementalRenderingEnabled() { return Boolean(callJson(this._id, 'isIncrementalRenderingEnabled')); }
    setImagePixels(elementId, width, height, pixels, format) { gp.setImagePixels(this._id, Number(elementId), Number(width), Number(height), toU8(pixels), format ?? null); }
    setImage(elementId, bytes) { gp.setImage(this._id, Number(elementId), toU8(bytes)); }
    registerFont(data) { gp.registerFont(this._id, toU8(data)); }
    getAutomationTree(forceRender) { return callJson(this._id, 'getAutomationTree', forceRender ?? null); }
    getElementBounds(id, forceRender) { return callJson(this._id, 'getElementBounds', { id: Number(id), forceRender: forceRender ?? null }); }
    getElementsAt(x, y, forceRender) { return callJson(this._id, 'getElementsAt', { x: Number(x), y: Number(y), forceRender: forceRender ?? null }); }
    getAllText() { return callJson(this._id, 'getAllText'); }
    getPaintedText() { return callJson(this._id, 'getPaintedText'); }
    getPaintedHighlights() { return callJson(this._id, 'getPaintedHighlights'); }
    simulateKeystrokes(s) { callJson(this._id, 'simulateKeystrokes', String(s)); }
    simulateKeyDown(k, h) { callJson(this._id, 'simulateKeyDown', { keystroke: String(k), isHeld: h ?? null }); }
    simulateKeyUp(k) { callJson(this._id, 'simulateKeyUp', String(k)); }
    simulateClick(x, y, button, modifiers) { callJson(this._id, 'simulateClick', { x, y, button: button ?? null, modifiers: modifiers ?? null }); }
    simulateMouseDown(x, y, button, modifiers) { callJson(this._id, 'simulateMouseDown', { x, y, button: button ?? null, modifiers: modifiers ?? null }); }
    simulateMouseUp(x, y, button, modifiers) { callJson(this._id, 'simulateMouseUp', { x, y, button: button ?? null, modifiers: modifiers ?? null }); }
    simulateMouseMove(x, y, pressedButton, modifiers) { callJson(this._id, 'simulateMouseMove', { x, y, pressedButton: pressedButton ?? null, modifiers: modifiers ?? null }); }
    simulateScrollWheel(x, y, deltaX, deltaY, modifiers, touchPhase) { callJson(this._id, 'simulateScrollWheel', { x, y, deltaX, deltaY, modifiers: modifiers ?? null, touchPhase: touchPhase ?? null }); }
    clockPause() { return callJson(this._id, 'clockPause'); }
    clockSet(nowMs) { return callJson(this._id, 'clockSet', Number(nowMs)); }
    clockFastForward(deltaMs) { return callJson(this._id, 'clockFastForward', Number(deltaMs)); }
    clockResume() { return callJson(this._id, 'clockResume'); }
    captureScreenshot() { throw new Error('captureScreenshot unavailable in embedded legacy host'); }
  }

  class CanvasGradient {
    constructor(spec) { this._spec = spec; }
    addColorStop(offset, color) { this._spec.stops.push([Number(offset), String(color)]); }
  }
  class ImageData {
    constructor(dataOrW, wOrH, maybeH) {
      if (typeof dataOrW === 'number') {
        this.width = dataOrW | 0;
        this.height = wOrH | 0;
        this.data = new Uint8ClampedArray(this.width * this.height * 4);
      } else {
        this.data = dataOrW instanceof Uint8ClampedArray ? dataOrW : new Uint8ClampedArray(dataOrW);
        this.width = wOrH | 0;
        this.height = maybeH !== undefined ? maybeH | 0 : Math.floor(this.data.length / (4 * Math.max(1, this.width)));
      }
    }
  }
  class LegacyCanvasContext2D {
    constructor(canvas) {
      this.canvas = canvas;
      this._id = canvas._id;
      this.imageSmoothingEnabled = true;
      this.imageSmoothingQuality = 'high';
      this.font = '14px sans-serif';
      this.textAlign = 'start';
      this.textBaseline = 'alphabetic';
      this.globalCompositeOperation = 'source-over';
      this._fill = '#000000';
      this._stroke = '#000000';
      this._alpha = 1;
      this._lw = 1;
      this._cap = 'butt';
      this._join = 'miter';
      this._sc = 'rgba(0,0,0,0)';
      this._sox = 0;
      this._soy = 0;
      this._sb = 0;
    }
    _op(o) { cv.execOp(this._id, JSON.stringify(o)); }
    _syncStyle() {
      const p = { op: 'setStyle', alpha: this._alpha, lineWidth: this._lw, lineCap: this._cap, lineJoin: this._join, shadowColor: this._sc, shadowOx: this._sox, shadowOy: this._soy, shadowBlur: this._sb };
      if (this._fill instanceof CanvasGradient) p.fillGrad = this._fill._spec; else p.fill = String(this._fill);
      if (this._stroke instanceof CanvasGradient) p.strokeGrad = this._stroke._spec; else p.stroke = String(this._stroke);
      this._op(p);
    }
    get fillStyle() { return this._fill; }
    set fillStyle(v) { this._fill = v; this._syncStyle(); }
    get strokeStyle() { return this._stroke; }
    set strokeStyle(v) { this._stroke = v; this._syncStyle(); }
    get globalAlpha() { return this._alpha; }
    set globalAlpha(v) { this._alpha = Number(v); this._syncStyle(); }
    get lineWidth() { return this._lw; }
    set lineWidth(v) { this._lw = Number(v); this._syncStyle(); }
    get lineCap() { return this._cap; }
    set lineCap(v) { this._cap = String(v); this._syncStyle(); }
    get lineJoin() { return this._join; }
    set lineJoin(v) { this._join = String(v); this._syncStyle(); }
    get shadowColor() { return this._sc; }
    set shadowColor(v) { this._sc = String(v); this._syncStyle(); }
    get shadowOffsetX() { return this._sox; }
    set shadowOffsetX(v) { this._sox = Number(v) || 0; this._syncStyle(); }
    get shadowOffsetY() { return this._soy; }
    set shadowOffsetY(v) { this._soy = Number(v) || 0; this._syncStyle(); }
    get shadowBlur() { return this._sb; }
    set shadowBlur(v) { this._sb = Number(v) || 0; this._syncStyle(); }
    save() { this._op({ op: 'save' }); }
    restore() { this._op({ op: 'restore' }); }
    resetTransform() { this._op({ op: 'resetTransform' }); }
    translate(x, y) { this._op({ op: 'translate', x: Number(x) || 0, y: Number(y) || 0 }); }
    scale(x, y) { this._op({ op: 'scale', x: Number(x) || 1, y: Number(y) || 1 }); }
    rotate(angle) { this._op({ op: 'rotate', angle: Number(angle) || 0 }); }
    setTransform(a, b, c, d, e, f) { this._op({ op: 'setTransform', a, b, c, d, e, f }); }
    clearRect(x, y, w, h) { this._op({ op: 'clearRect', x, y, w, h }); }
    fillRect(x, y, w, h) { this._syncStyle(); this._op({ op: 'fillRect', x, y, w, h }); }
    strokeRect(x, y, w, h) { this._syncStyle(); this._op({ op: 'strokeRect', x, y, w, h }); }
    beginPath() { this._op({ op: 'beginPath' }); }
    closePath() { this._op({ op: 'closePath' }); }
    moveTo(x, y) { this._op({ op: 'moveTo', x, y }); }
    lineTo(x, y) { this._op({ op: 'lineTo', x, y }); }
    quadraticCurveTo(cx, cy, x, y) { this._op({ op: 'quadTo', cx, cy, x, y }); }
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) { this._op({ op: 'cubicTo', c1x, c1y, c2x, c2y, x, y }); }
    rect(x, y, w, h) { this._op({ op: 'rect', x, y, w, h }); }
    roundRect(x, y, w, h) { this._op({ op: 'rect', x, y, w, h }); }
    arc(x, y, r, start, end, ccw = false) { this._op({ op: 'arc', x, y, r, start, end, ccw: Boolean(ccw) }); }
    fill() { this._syncStyle(); this._op({ op: 'fill' }); }
    stroke() { this._syncStyle(); this._op({ op: 'stroke' }); }
    clip() {}
    setLineDash() {}
    fillText() {}
    strokeText() {}
    measureText(t) { return { width: String(t).length * 7 }; }
    createLinearGradient(x0, y0, x1, y1) { return new CanvasGradient({ linear: true, x0, y0, x1, y1, r0: 0, r1: 0, stops: [] }); }
    createRadialGradient(x0, y0, r0, x1, y1, r1) { return new CanvasGradient({ linear: false, x0, y0, x1, y1, r0, r1, stops: [] }); }
    drawImage(src, ...args) {
      if (!src || typeof src._id !== 'number') return;
      let sx = 0, sy = 0, sw = src.width, sh = src.height, dx = 0, dy = 0, dw = src.width, dh = src.height;
      if (args.length === 2) [dx, dy] = args;
      else if (args.length === 4) [dx, dy, dw, dh] = args;
      else if (args.length >= 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
      this._syncStyle();
      cv.drawImage(JSON.stringify({ dst: this._id, src: src._id, sx, sy, sw, sh, dx, dy, dw, dh }));
    }
    getImageData(x, y, w, h) {
      const u8 = cv.getImageData(this._id, x | 0, y | 0, Math.max(1, w | 0), Math.max(1, h | 0));
      return new ImageData(new Uint8ClampedArray(u8.buffer, u8.byteOffset, u8.byteLength), Math.max(1, w | 0), Math.max(1, h | 0));
    }
    putImageData(imgData, dx, dy) {
      const u8 = new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength);
      cv.putImageData(this._id, dx | 0, dy | 0, imgData.width | 0, imgData.height | 0, u8);
    }
  }
  class LegacyCanvas {
    constructor(width, height, existingId) {
      this.width = Math.max(1, width | 0);
      this.height = Math.max(1, height | 0);
      this._id = existingId !== undefined ? existingId : cv.create(this.width, this.height);
      this._ctx = null;
    }
    getContext(kind) { if (kind !== '2d') return null; return (this._ctx ??= new LegacyCanvasContext2D(this)); }
    toDataURL(mime = 'image/png') { return cv.toDataURL(this._id, String(mime)); }
    toBuffer(mime = 'image/png') {
      const url = this.toDataURL(mime);
      const comma = url.indexOf(',');
      return comma >= 0 ? Buffer.from(url.slice(comma + 1), 'base64') : Buffer.alloc(0);
    }
  }

  g.__hausNativeModules = {
    '@gpuix/native': {
      __napiBindingTarget: 'native',
      GpuixRenderer,
      isTerminal: () => Boolean(gp.isTerminal()),
      hasTestGpuixRenderer: () => false,
      async checkUpdate(currentVersion, options) {
        if (!options?.endpoints?.length || !options?.pubkey) throw new Error('endpoints and pubkey are required');
        for (const ep of options.endpoints) {
          const res = await g.fetch(ep, { headers: options.headers ? Object.fromEntries(options.headers.map((h) => [h.name, h.value])) : undefined });
          if (!res.ok) continue;
          const json = await res.text();
          const selectedJson = gp.selectUpdateFromManifest(String(currentVersion), json);
          if (!selectedJson) return null;
          const meta = JSON.parse(selectedJson);
          return {
            currentVersion: meta.currentVersion,
            version: meta.version,
            notes: meta.notes,
            async downloadAndInstall() {
              const bin = await (await g.fetch(meta.url)).bytes();
              gp.verifyUpdateSignature(bin, options.pubkey, meta.signature);
              return true;
            },
          };
        }
        return null;
      },
    },
    '@napi-rs/canvas': {
      Canvas: LegacyCanvas,
      Image: LegacyCanvas,
      ImageData,
      GlobalFonts: { families: [], registerFromPath: () => {}, register: () => {} },
      createCanvas: (w, h) => new LegacyCanvas(w, h),
      async loadImage(src) {
        let bytes;
        if (typeof src === 'string') {
          if (src.startsWith('data:')) {
            const comma = src.indexOf(',');
            const hdr = src.slice(5, comma).toLowerCase();
            const body = src.slice(comma + 1);
            bytes = hdr.includes(';base64') ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body), 'utf8');
          } else {
            bytes = fsN.readFile(src);
          }
        } else {
          bytes = toU8(src);
        }
        const meta = JSON.parse(cv.loadImage(toU8(bytes)));
        return new LegacyCanvas(meta.width, meta.height, meta.id);
      },
    },
  };
})();

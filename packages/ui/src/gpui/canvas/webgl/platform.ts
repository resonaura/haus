/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import koffi from 'koffi';
import type { KoffiLib, KoffiModule, PlatformContextHandle } from './types.js';

function loadKoffi(): KoffiModule {
  return {
    load(path: string): KoffiLib {
      const lib = koffi.load(path);
      return {
        func(signature: string) {
          const fn = lib.func(signature);
          return (...args: unknown[]) => fn(...args);
        },
      };
    },
  };
}

function runtimePlatform(): string {
  const proc = (globalThis as { readonly process?: { readonly platform?: string } }).process;
  return proc?.platform ?? '';
}

let activeNativeContext: object | null = null;

function createCachedMakeCurrent(
  token: object,
  applyCurrent: () => void,
  applyClear: () => void,
  destroy: () => void,
): { makeCurrent: () => void; dispose: () => void } {
  let disposed = false;
  activeNativeContext = token;
  return {
    makeCurrent: () => {
      if (disposed || activeNativeContext === token) return;
      applyCurrent();
      activeNativeContext = token;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (activeNativeContext === token) {
        applyClear();
        activeNativeContext = null;
      }
      destroy();
    },
  };
}

function createMacOsContext(koffi: KoffiModule): PlatformContextHandle {
  const glLib = koffi.load('/System/Library/Frameworks/OpenGL.framework/OpenGL');
  const choose = glLib.func(
    'int CGLChoosePixelFormat(const int *attribs, _Out_ void **pix, _Out_ int *npix)',
  );
  const create = glLib.func('int CGLCreateContext(void *pix, void *share, _Out_ void **ctx)');
  const setCurrent = glLib.func('int CGLSetCurrentContext(void *ctx)');
  const destroyPix = glLib.func('int CGLDestroyPixelFormat(void *pix)');
  const destroyCtx = glLib.func('int CGLDestroyContext(void *ctx)');

  // kCGLPFAOpenGLProfile(99)=GL4_Core(0x4100), kCGLPFAAccelerated(73), kCGLPFAAllowOfflineRenderers(96)
  const attribs = new Int32Array([99, 0x4100, 73, 96, 0]);
  const pixOut: unknown[] = [null];
  const npixOut = new Int32Array(1);
  const err1 = choose(attribs, pixOut, npixOut) as number;
  if (err1 !== 0 || !pixOut[0]) {
    throw new Error(`macOS CGLChoosePixelFormat failed (${err1})`);
  }
  const ctxOut: unknown[] = [null];
  const err2 = create(pixOut[0], null, ctxOut) as number;
  destroyPix(pixOut[0]);
  if (err2 !== 0 || !ctxOut[0]) {
    throw new Error(`macOS CGLCreateContext failed (${err2})`);
  }
  const ctxHandle = ctxOut[0];
  setCurrent(ctxHandle);
  const token = {};
  const lifecycle = createCachedMakeCurrent(
    token,
    () => void setCurrent(ctxHandle),
    () => void setCurrent(null),
    () => void destroyCtx(ctxHandle),
  );
  return {
    glLib,
    targetGlslVersion: 410,
    ...lifecycle,
  };
}

function createLinuxEglContext(koffi: KoffiModule): PlatformContextHandle {
  const egl = koffi.load('libEGL.so.1');
  const glLib = koffi.load('libGL.so.1');
  const getDisplay = egl.func('void *eglGetDisplay(void *displayId)');
  const init = egl.func('uint32_t eglInitialize(void *dpy, _Out_ int *major, _Out_ int *minor)');
  const bindApi = egl.func('uint32_t eglBindAPI(uint32_t api)');
  const chooseConfig = egl.func(
    'uint32_t eglChooseConfig(void *dpy, const int *attribs, _Out_ void **configs, int configSize, _Out_ int *numConfig)',
  );
  const createPbuffer = egl.func(
    'void *eglCreatePbufferSurface(void *dpy, void *config, const int *attribs)',
  );
  const createContext = egl.func(
    'void *eglCreateContext(void *dpy, void *config, void *share, const int *attribs)',
  );
  const makeCurrent = egl.func(
    'uint32_t eglMakeCurrent(void *dpy, void *draw, void *read, void *ctx)',
  );
  const destroyContext = egl.func('uint32_t eglDestroyContext(void *dpy, void *ctx)');
  const destroySurface = egl.func('uint32_t eglDestroySurface(void *dpy, void *surface)');

  const dpy = getDisplay(null);
  if (!dpy) throw new Error('Linux eglGetDisplay returned null');
  const major = new Int32Array(1);
  const minor = new Int32Array(1);
  if (!init(dpy, major, minor)) throw new Error('Linux eglInitialize failed');
  bindApi(0x30a2); // EGL_OPENGL_API
  const cfgAttribs = new Int32Array([0x3033, 0x0001, 0x3040, 0x0008, 0x3038]);
  const configs: unknown[] = [null];
  const numCfg = new Int32Array(1);
  if (!chooseConfig(dpy, cfgAttribs, configs, 1, numCfg) || !configs[0]) {
    throw new Error('Linux eglChooseConfig failed');
  }
  const surface = createPbuffer(dpy, configs[0], new Int32Array([0x3057, 16, 0x3056, 16, 0x3038]));
  const ctxAttribs = new Int32Array([0x3098, 3, 0x30fb, 3, 0x30fd, 0x0001, 0x3038]);
  const ctx = createContext(dpy, configs[0], null, ctxAttribs);
  if (!ctx) throw new Error('Linux eglCreateContext failed');
  makeCurrent(dpy, surface, surface, ctx);
  const token = {};
  const lifecycle = createCachedMakeCurrent(
    token,
    () => void makeCurrent(dpy, surface, surface, ctx),
    () => void makeCurrent(dpy, null, null, null),
    () => {
      destroyContext(dpy, ctx);
      if (surface) destroySurface(dpy, surface);
    },
  );
  return {
    glLib,
    targetGlslVersion: 330,
    ...lifecycle,
  };
}

function createWindowsWglContext(): PlatformContextHandle {
  const user32 = koffi.load('user32.dll');
  const gdi32 = koffi.load('gdi32.dll');
  const opengl32 = koffi.load('opengl32.dll');

  const createWindowEx = user32.func(
    'void *CreateWindowExA(uint32_t exStyle, const char *cls, const char *title, uint32_t style, int x, int y, int w, int h, void *parent, void *menu, void *inst, void *param)',
  );
  const destroyWindow = user32.func('int DestroyWindow(void *hwnd)');
  const getDC = user32.func('void *GetDC(void *hwnd)');
  const releaseDC = user32.func('int ReleaseDC(void *hwnd, void *hdc)');
  const choosePixelFormat = gdi32.func('int ChoosePixelFormat(void *hdc, const uint8_t *pfd)');
  const setPixelFormat = gdi32.func('int SetPixelFormat(void *hdc, int fmt, const uint8_t *pfd)');
  const wglCreateContext = opengl32.func('void *wglCreateContext(void *hdc)');
  const wglDeleteContext = opengl32.func('int wglDeleteContext(void *hglrc)');
  const wglMakeCurrent = opengl32.func('int wglMakeCurrent(void *hdc, void *hglrc)');
  const wglGetProcAddress = opengl32.func('void *wglGetProcAddress(const char *name)');

  const hwnd = createWindowEx(0, 'STATIC', 'HausGL', 0, 0, 0, 16, 16, null, null, null, null);
  if (!hwnd) throw new Error('Windows CreateWindowExA failed for offscreen GL window');
  const hdc = getDC(hwnd);
  if (!hdc) {
    destroyWindow(hwnd);
    throw new Error('Windows GetDC failed for offscreen GL window');
  }
  const pfd = new Uint8Array(40);
  const pfdView = new DataView(pfd.buffer);
  pfdView.setUint16(0, 40, true); // nSize
  pfdView.setUint16(2, 1, true); // nVersion
  pfdView.setUint32(4, 0x20 | 0x04 | 0x01, true); // PFD_SUPPORT_OPENGL | PFD_DRAW_TO_WINDOW | PFD_DOUBLEBUFFER
  pfd[9] = 32; // cColorBits
  pfd[23] = 24; // cDepthBits
  pfd[24] = 8; // cStencilBits
  const pixelFmt = choosePixelFormat(hdc, pfd) as number;
  if (!pixelFmt || !setPixelFormat(hdc, pixelFmt, pfd)) {
    releaseDC(hwnd, hdc);
    destroyWindow(hwnd);
    throw new Error('Windows SetPixelFormat failed for offscreen GL context');
  }
  const legacyCtx = wglCreateContext(hdc);
  if (!legacyCtx) {
    releaseDC(hwnd, hdc);
    destroyWindow(hwnd);
    throw new Error('Windows wglCreateContext failed');
  }
  wglMakeCurrent(hdc, legacyCtx);

  // Upgrade to OpenGL 3.3 Core Profile when wglCreateContextAttribsARB is available.
  let ctx = legacyCtx;
  const createAttribsPtr = wglGetProcAddress('wglCreateContextAttribsARB');
  if (createAttribsPtr) {
    const proto = koffi.proto(
      'void *__stdcall WglCreateContextAttribsARB(void *hdc, void *share, const int *attribs)',
    );
    const createAttribs = koffi.decode(createAttribsPtr, proto) as (
      hdcArg: unknown,
      share: unknown,
      attribs: Int32Array,
    ) => unknown;
    // WGL_CONTEXT_MAJOR_VERSION_ARB(0x2091)=3, MINOR(0x2092)=3, PROFILE_MASK(0x9126)=CORE(1)
    const coreCtx = createAttribs(hdc, null, new Int32Array([0x2091, 3, 0x2092, 3, 0x9126, 1, 0]));
    if (coreCtx) {
      wglMakeCurrent(hdc, coreCtx);
      wglDeleteContext(legacyCtx);
      ctx = coreCtx;
    }
  }

  let protoCounter = 0;
  const glLib: KoffiLib = {
    func(signature: string) {
      try {
        const fn = opengl32.func(signature);
        return (...args: unknown[]) => fn(...args);
      } catch {
        const match = signature.match(/\b(gl[A-Za-z0-9_]+)\s*\(/);
        const symbol = match?.[1];
        if (!symbol) throw new Error(`Cannot parse GL symbol from signature: ${signature}`);
        const ptr = wglGetProcAddress(symbol);
        if (!ptr) throw new Error(`Windows wglGetProcAddress(${symbol}) returned null`);
        const protoSig = signature.replace(symbol, `__stdcall HausWgl_${symbol}_${++protoCounter}`);
        const proto = koffi.proto(protoSig);
        const fn = koffi.decode(ptr, proto) as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => fn(...args);
      }
    },
  };

  const token = {};
  const lifecycle = createCachedMakeCurrent(
    token,
    () => void wglMakeCurrent(hdc, ctx),
    () => void wglMakeCurrent(null, null),
    () => {
      wglDeleteContext(ctx);
      releaseDC(hwnd, hdc);
      destroyWindow(hwnd);
    },
  );
  return {
    glLib,
    targetGlslVersion: 330,
    ...lifecycle,
  };
}

/** Creates an offscreen OS hardware OpenGL Core Profile context (macOS CGL / Linux EGL / Windows WGL). */
export function createPlatformGlContext(): PlatformContextHandle {
  const koffiMod = loadKoffi();
  const platform = runtimePlatform();
  if (platform === 'darwin') return createMacOsContext(koffiMod);
  if (platform === 'linux') return createLinuxEglContext(koffiMod);
  if (platform === 'win32') return createWindowsWglContext();
  throw new Error(`Native offscreen WebGL2 is not yet configured for ${platform}`);
}

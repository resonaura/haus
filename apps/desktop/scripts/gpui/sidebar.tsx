/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import * as koffi from 'koffi';
import { sidebarWidths } from '@haus/ui/components';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { HausUiProvider } from '@haus/ui/primitives';
import { DESKTOP_TRAFFIC_LIGHT_POSITION, DESKTOP_WINDOW_BOUNDS } from '@haus/ui/tokens';
import { Preview } from '../../src/gpui/preview.js';
import { GpuiWindow } from '../../src/gpui/window.js';
import { appKitBridge, findAppKitWindow } from '../../src/platform/appkit.js';
import { AppKitSidebar } from '../../src/platform/sidebar.js';
import { buildGpuiWindowOptions } from '../../src/platform/window-controls.js';
import { closeMacFixtureWindow } from './close.js';

assert.equal(process.platform, 'darwin', 'AppKit sidebar verification requires macOS.');
const title = 'Haus · Sidebar fixture';
const closed = Promise.withResolvers<number>();
const window = new GpuiWindow(
  buildGpuiWindowOptions({
    title,
    focus: false,
  }),
  closed.resolve,
);
assert(window.sidebar);
const bridge = appKitBridge(koffi);
const glassClass = bridge.klass('NSGlassEffectView');
const vibrancyClass = bridge.klass('NSVisualEffectView');
const defaultClass = glassClass ?? vibrancyClass;
const appKitWindow = findAppKitWindow(bridge, title);
assert(appKitWindow, 'GPUIX did not create an AppKit window.');
assert.equal(bridge.readFlag(appKitWindow, 'isOpaque'), false);
assert.equal(bridge.readFlag(appKitWindow, 'titlebarAppearsTransparent'), true);

// Verify unified Electron/GPUIX traffic-light position, fullscreen primary behavior, and visibleFrame fit.
{
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const sel = objc.func('void *sel_registerName(const char *name)');
  const rectStruct = koffi.struct({
    origin: koffi.struct({ x: 'double', y: 'double' }),
    size: koffi.struct({ width: 'double', height: 'double' }),
  });
  // NSRect (32 bytes) uses objc_msgSend_stret on Intel macOS and objc_msgSend on Apple Silicon.
  const sendRectRaw =
    process.arch === 'x64'
      ? objc.func('objc_msgSend_stret', 'void', [
          koffi.out(koffi.pointer(rectStruct)),
          'void *',
          'void *',
        ])
      : objc.func('objc_msgSend', rectStruct, ['void *', 'void *']);
  const sendRect = (
    target: unknown,
    selector: unknown,
  ): { origin: { x: number; y: number }; size: { width: number; height: number } } => {
    if (process.arch !== 'x64') return sendRectRaw(target, selector);
    const out = {};
    sendRectRaw(out, target, selector);
    return out as { origin: { x: number; y: number }; size: { width: number; height: number } };
  };
  const sendButton = objc.func('objc_msgSend', 'void *', ['void *', 'void *', 'uint64']);
  const sendUlong = objc.func('objc_msgSend', 'uint64', ['void *', 'void *']);

  const collectionBehavior = sendUlong(appKitWindow, sel('collectionBehavior'));
  assert(
    (collectionBehavior & (1 << 7)) !== 0,
    `Expected NSWindowCollectionBehaviorFullScreenPrimary (1 << 7), got ${collectionBehavior}`,
  );

  const screen = bridge.id(appKitWindow, 'screen');
  assert(screen, 'Expected window to resolve an NSScreen.');
  const visibleFrame = sendRect(screen, sel('visibleFrame'));
  const winFrame = sendRect(appKitWindow, sel('frame'));
  const clampedWidth = DESKTOP_WINDOW_BOUNDS.width > visibleFrame.size.width;
  const clampedHeight = DESKTOP_WINDOW_BOUNDS.height > visibleFrame.size.height;
  // On compact VM displays, launching the fixture process adds a Dock icon which can
  // shift NSScreen.visibleFrame by a few points between NSWindow creation and readback.
  if (clampedWidth) {
    assert(
      winFrame.size.width <= visibleFrame.size.width + 0.5 &&
        winFrame.size.width >= visibleFrame.size.width - 16,
      `Expected clamped width near visibleFrame (${visibleFrame.size.width}), got ${winFrame.size.width}`,
    );
  } else {
    assert.equal(winFrame.size.width, DESKTOP_WINDOW_BOUNDS.width);
  }
  if (clampedHeight) {
    assert(
      winFrame.size.height <= visibleFrame.size.height + 0.5 &&
        winFrame.size.height >= visibleFrame.size.height - 16,
      `Expected clamped height near visibleFrame (${visibleFrame.size.height}), got ${winFrame.size.height}`,
    );
  } else {
    assert.equal(winFrame.size.height, DESKTOP_WINDOW_BOUNDS.height);
  }
  assert(winFrame.origin.x >= visibleFrame.origin.x - 0.5);
  assert(winFrame.origin.y >= visibleFrame.origin.y - 0.5);
  assert(
    winFrame.origin.y + winFrame.size.height <=
      visibleFrame.origin.y + visibleFrame.size.height + 0.5,
  );
  if (
    Math.abs(winFrame.size.width - visibleFrame.size.width) < 0.5 &&
    Math.abs(winFrame.size.height - visibleFrame.size.height) < 0.5
  ) {
    assert.equal(window.isMaximized(), true);
  }

  const closeBtn = sendButton(appKitWindow, sel('standardWindowButton:'), 0); // NSWindowCloseButton
  assert(closeBtn, 'Expected native NSWindowCloseButton.');
  const closeFrame = sendRect(closeBtn, sel('frame'));
  const titlebarContainer = bridge.id(bridge.id(closeBtn, 'superview'), 'superview');
  const titlebarFrame = sendRect(titlebarContainer, sel('frame'));
  const closeTopFromWindow =
    winFrame.size.height - (titlebarFrame.origin.y + closeFrame.origin.y + closeFrame.size.height);
  assert(
    Math.abs(closeFrame.origin.x - DESKTOP_TRAFFIC_LIGHT_POSITION.x) <= 0.5,
    `Expected traffic-light x=${DESKTOP_TRAFFIC_LIGHT_POSITION.x}, got ${closeFrame.origin.x}`,
  );
  assert(
    Math.abs(closeTopFromWindow - DESKTOP_TRAFFIC_LIGHT_POSITION.y) <= 0.5,
    `Expected traffic-light y=${DESKTOP_TRAFFIC_LIGHT_POSITION.y}, got ${closeTopFromWindow}`,
  );
}
const root = bridge.id(bridge.id(appKitWindow, 'contentView'), 'retain');
assert(root);

let reduceTransparency = false;
const vibrancy = new AppKitSidebar(
  {
    ...bridge,
    klass: (name) => (name === 'NSGlassEffectView' ? null : bridge.klass(name)),
    readFlag: (object, name) =>
      name === 'accessibilityDisplayShouldReduceTransparency'
        ? reduceTransparency
        : bridge.readFlag(object, name),
  },
  title,
);

function verifyAttachedMaterial(expectedClass: bigint | null, width: number, dark: boolean) {
  const [effect] = bridge.objects(bridge.id(root, 'subviews'));
  assert(effect, 'AppKit did not attach a sidebar effect behind the GPU content.');
  assert.equal(bridge.id(effect, 'class'), expectedClass);
  assert.equal(bridge.id(effect, 'superview'), root);
  assert.equal(bridge.id(effect, 'appearance'), bridge.appearance(dark));
  const bounds = bridge.bounds(effect);
  assert.equal(bounds.size.width, width);
  assert.equal(bounds.size.height, bridge.bounds(root).size.height);
}

function verifyDetached() {
  const children = [...bridge.objects(bridge.id(root, 'subviews'))];
  assert(
    children.every((view) => ![glassClass, vibrancyClass].includes(bridge.id(view, 'class'))),
    'The native sidebar effect remained attached.',
  );
}

let exit = 0;
try {
  const workspace = bridge.id(bridge.klass('NSWorkspace'), 'sharedWorkspace');
  window.mount(
    <HausUiProvider contentHost={GPUIX_CONTENT_HOST} mode="dark">
      <Preview platform={{}} sidebar={window.sidebar} />
    </HausUiProvider>,
  );
  if (bridge.readFlag(workspace, 'accessibilityDisplayShouldReduceTransparency')) {
    assert.equal(window.sidebar.getSnapshot(), false);
    verifyDetached();
  } else {
    assert(window.sidebar.getSnapshot());
    verifyAttachedMaterial(defaultClass, sidebarWidths.expanded, true);
  }
  window.sidebar.dispose();
  verifyDetached();

  vibrancy.update(sidebarWidths.expanded, true);
  verifyAttachedMaterial(vibrancyClass, sidebarWidths.expanded, true);
  vibrancy.update(sidebarWidths.compact, false);
  verifyAttachedMaterial(vibrancyClass, sidebarWidths.compact, false);

  // Resize only the local fixture window through AppKit.
  const objc = koffi.load('/usr/lib/libobjc.A.dylib');
  const selector = objc.func('void *sel_registerName(const char *name)');
  const size = koffi.struct({ width: 'double', height: 'double' });
  const resize = objc.func('objc_msgSend', 'void', ['void *', 'void *', size]);
  const height = bridge.bounds(root).size.height;
  resize(appKitWindow, selector('setContentSize:'), { width: 640, height: 460 });
  assert.notEqual(bridge.bounds(root).size.height, height);
  verifyAttachedMaterial(vibrancyClass, sidebarWidths.compact, false);

  reduceTransparency = true;
  await delay(500);
  assert.equal(vibrancy.getSnapshot(), false);
  verifyDetached();
  reduceTransparency = false;
  await delay(500);
  assert(vibrancy.getSnapshot());
  verifyAttachedMaterial(vibrancyClass, sidebarWidths.compact, false);
  vibrancy.dispose();

  if (!bridge.readFlag(workspace, 'accessibilityDisplayShouldReduceTransparency')) {
    window.sidebar.update(sidebarWidths.expanded, true);
    verifyAttachedMaterial(defaultClass, sidebarWidths.expanded, true);
  }
  await closeMacFixtureWindow(title);
  const code = await Promise.race([
    closed.promise,
    delay(5000, undefined, { ref: false }).then(() => {
      throw new Error('The sidebar fixture did not finish closing.');
    }),
  ]);
  assert.equal(code, 0);
  verifyDetached();
  console.log('Native AppKit sidebar attachment, vibrancy, resize, theme and cleanup passed.');
} catch (error) {
  console.error(error);
  exit = 1;
} finally {
  vibrancy.dispose();
  await window.close();
  bridge.send(root, 'release');
  process.exit(exit);
}

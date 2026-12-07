/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface CameraSnapshotFrame {
  image: string;
  receivedAt: number;
  capturedAt?: number;
  fresh: boolean;
}

export type CameraPreviewSnapshot = CameraSnapshotFrame | string;

const demoSceneKeys = ['entryway', 'garden', 'living-room'] as const;
export type DemoSceneKey = (typeof demoSceneKeys)[number];

export function resolveDemoSceneKey(scene: unknown, index = 0): DemoSceneKey {
  if (scene === 'front-door') return 'entryway';
  if (scene === 'garden' || scene === 'living-room') return scene;
  return demoSceneKeys[index % demoSceneKeys.length] ?? 'entryway';
}

const DEMO_FALLBACK_SVGS: Record<DemoSceneKey, string> = {
  entryway:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2c241d"/><stop offset="55%" stop-color="#473422"/><stop offset="100%" stop-color="#141312"/></linearGradient><radialGradient id="l" cx="52%" cy="32%" r="48%"><stop offset="0%" stop-color="#f6c786" stop-opacity="0.48"/><stop offset="100%" stop-color="#f6c786" stop-opacity="0"/></radialGradient></defs><rect width="320" height="180" fill="url(#g)"/><rect width="320" height="180" fill="url(#l)"/></svg>',
  garden:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#13221c"/><stop offset="55%" stop-color="#1f3a2c"/><stop offset="100%" stop-color="#0e1412"/></linearGradient><radialGradient id="l" cx="72%" cy="28%" r="55%"><stop offset="0%" stop-color="#8ec7a6" stop-opacity="0.38"/><stop offset="100%" stop-color="#8ec7a6" stop-opacity="0"/></radialGradient></defs><rect width="320" height="180" fill="url(#g)"/><rect width="320" height="180" fill="url(#l)"/></svg>',
  'living-room':
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1b2029"/><stop offset="55%" stop-color="#312b28"/><stop offset="100%" stop-color="#111216"/></linearGradient><radialGradient id="l" cx="38%" cy="35%" r="52%"><stop offset="0%" stop-color="#f1b47b" stop-opacity="0.42"/><stop offset="100%" stop-color="#f1b47b" stop-opacity="0"/></radialGradient></defs><rect width="320" height="180" fill="url(#g)"/><rect width="320" height="180" fill="url(#l)"/></svg>',
};

export function demoCameraFallbackSvgDataUri(scene: unknown, index = 0): string {
  const key = resolveDemoSceneKey(scene, index);
  return `data:image/svg+xml,${encodeURIComponent(DEMO_FALLBACK_SVGS[key])}`;
}

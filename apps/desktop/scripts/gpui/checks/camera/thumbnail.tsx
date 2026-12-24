/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { createTestRoot, hasNativeTestRenderer } from '@kgx/react/testing';
import { CameraPreviewTile } from '@haus/ui/components';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { insets, pct, px, rgba, SolidMaterial } from '@kgx/ir';
import { Box, KgxUiProvider } from '@kgx/ui';
import { LiveCameraThumbnail } from '@haus/client/camera';
import { requireGpuiBun } from '../../../../src/gpui/bun.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required for camera thumbnail check');

const output = resolve(process.argv[2] ?? '/tmp/haus-camera-thumbnail-check');
mkdirSync(output, { recursive: true });

const width = 480;
const height = 310;
const cardX = 40;
const cardY = 40;
const cardW = 400;
const cardH = 225;

async function solidPng(r: number, g: number, b: number): Promise<string> {
  const buf = await sharp({
    create: { width: 400, height: 225, channels: 4, background: { r, g, b, alpha: 1 } },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${buf.toString('base64')}`;
}

async function zoomPatternPng(): Promise<string> {
  const raw = Buffer.alloc(400 * 225 * 4);
  for (let y = 0; y < 225; y++) {
    for (let x = 0; x < 400; x++) {
      const i = (y * 400 + x) * 4;
      const isBar = x >= 310 && x < 334 && y >= 60 && y < 140;
      raw[i] = isBar ? 255 : 255;
      raw[i + 1] = isBar ? 255 : 212;
      raw[i + 2] = isBar ? 255 : 0;
      raw[i + 3] = 255;
    }
  }
  const buf = await sharp(raw, { raw: { width: 400, height: 225, channels: 4 } })
    .png()
    .toBuffer();
  return `data:image/png;base64,${buf.toString('base64')}`;
}

async function capture(
  renderer: ReturnType<typeof createTestRoot>['renderer'],
  name: string,
): Promise<{
  readonly filePath: string;
  readonly pixel: (x: number, y: number) => readonly [number, number, number];
}> {
  const filePath = `${output}/${name}.png`;
  renderer.captureScreenshot(filePath);
  const { data, info } = await sharp(filePath)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const scale = info.width / width;
  return {
    filePath,
    pixel(x: number, y: number) {
      const pxX = Math.floor(x * scale);
      const pxY = Math.floor(y * scale);
      const offset = (pxY * info.width + pxX) * info.channels;
      return [data[offset]!, data[offset + 1]!, data[offset + 2]!] as const;
    },
  };
}

async function advanceFrames(
  renderer: ReturnType<typeof createTestRoot>['renderer'],
  steps: number,
  stepMs = 30,
) {
  for (let i = 0; i < steps; i++) {
    await delay(stepMs);
    renderer.dispatchNativeEvents();
    renderer.flush();
  }
}

async function checkFirstLoadFadeIn(): Promise<void> {
  const green = await solidPng(0, 230, 50);
  const blue = await solidPng(20, 120, 255);
  let resolveFetch: ((value: string | null) => void) | undefined;
  let calls = 0;

  const fetchSnapshot = (): Promise<string | null> => {
    calls += 1;
    if (calls === 1) {
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    }
    return Promise.resolve(blue);
  };

  const root = createTestRoot({ width, height });
  try {
    root.render(
      <KgxUiProvider mode="dark" contentHost={HAUS_CONTENT_HOST}>
        <Box
          style={{
            layout: {
              width: pct(100),
              height: pct(100),
              padding: insets(cardY, cardX, cardY, cardX),
            },
            material: new SolidMaterial(rgba(20, 40, 80, 1)),
          }}
        >
          <Box style={{ layout: { width: px(cardW), height: px(cardH) } }}>
            <CameraPreviewTile
              id="fade-tile"
              name="Fade Cam"
              label="Fade Cam"
              preview={
                <LiveCameraThumbnail
                  cameraId="cam-fade"
                  name="Fade Cam"
                  index={0}
                  fetchSnapshot={fetchSnapshot}
                />
              }
              onOpen={() => undefined}
            />
          </Box>
        </Box>
      </KgxUiProvider>,
    );

    await advanceFrames(root.renderer, 4);
    const placeholder = await capture(root.renderer, '01-placeholder');
    const [, g0] = placeholder.pixel(cardX + 100, cardY + 90);
    assert(g0 < 60, `Expected placeholder before snapshot resolves, got green=${g0}`);

    assert(resolveFetch, 'fetchSnapshot was not invoked on mount');
    resolveFetch(green);

    await advanceFrames(root.renderer, 4, 25);
    const midFade = await capture(root.renderer, '02-mid-fade');
    await advanceFrames(root.renderer, 20, 30);
    const settled = await capture(root.renderer, '03-settled');

    const [, gMid] = midFade.pixel(cardX + 100, cardY + 90);
    const [, gDone] = settled.pixel(cardX + 100, cardY + 90);
    assert(
      gMid > g0 + 10 && gMid < gDone - 10,
      `Expected smooth first-load fade-in (${g0} -> ${gMid} -> ${gDone})`,
    );
    assert(gDone > 200, `Expected settled snapshot opacity 1, got green=${gDone}`);
  } finally {
    root.unmount();
  }
}

async function checkHoverZoomAndRoundedCorners(): Promise<void> {
  const pattern = await zoomPatternPng();
  const root = createTestRoot({ width, height });
  try {
    root.render(
      <KgxUiProvider mode="dark" contentHost={HAUS_CONTENT_HOST}>
        <Box
          style={{
            layout: {
              width: pct(100),
              height: pct(100),
              padding: insets(cardY, cardX, cardY, cardX),
            },
            material: new SolidMaterial(rgba(20, 40, 80, 1)),
          }}
        >
          <Box style={{ layout: { width: px(cardW), height: px(cardH) } }}>
            <CameraPreviewTile
              id="zoom-tile"
              name="Zoom Cam"
              label="Zoom Cam"
              preview={
                <LiveCameraThumbnail
                  cameraId="cam-zoom"
                  name="Zoom Cam"
                  index={0}
                  fetchSnapshot={async () => pattern}
                />
              }
              onOpen={() => undefined}
            />
          </Box>
        </Box>
      </KgxUiProvider>,
    );

    await advanceFrames(root.renderer, 24, 30);
    const rest = await capture(root.renderer, '04-hover-rest');

    const findBarRightEdge = (shot: Awaited<ReturnType<typeof capture>>) => {
      let maxWhiteX = -1;
      for (let x = cardX + 300; x < cardX + 370; x++) {
        const [r, g, b] = shot.pixel(x, cardY + 95);
        if (r > 235 && g > 235 && b > 235) maxWhiteX = x;
      }
      return maxWhiteX;
    };

    const restCorner = rest.pixel(cardX + 2, cardY + 2);
    const restEdge = findBarRightEdge(rest);
    assert(
      restCorner[0] < 45 && restCorner[2] > 60,
      `Expected rounded corner background at rest, got rgb(${restCorner.join(',')})`,
    );

    root.renderer.nativeSimulateMouseMove(cardX + cardW / 2, cardY + cardH / 2);
    root.renderer.dispatchNativeEvents();
    await advanceFrames(root.renderer, 24, 30);

    let hovered = await capture(root.renderer, '05-hover-active');
    // A busy machine has not finished the zoom by now.
    for (let wait = 0; wait < 20 && findBarRightEdge(hovered) <= restEdge + 2; wait += 1) {
      await advanceFrames(root.renderer, 6, 30);
      hovered = await capture(root.renderer, '05-hover-active');
    }
    const hoveredCorner = hovered.pixel(cardX + 2, cardY + 2);
    const hoveredEdge = findBarRightEdge(hovered);
    assert(
      hoveredCorner[0] < 45 && hoveredCorner[2] > 60,
      `Rounded corner bled under hover zoom! Got rgb(${hoveredCorner.join(',')})`,
    );
    assert(
      hoveredEdge > restEdge + 2,
      `Expected hovered snapshot bar to zoom outward: restEdge=${restEdge}, hoveredEdge=${hoveredEdge}`,
    );

    console.log(
      `PASS camera thumbnail fade-in and hover zoom (edge ${restEdge} -> ${hoveredEdge}, corner rest=${restCorner.join(',')} hover=${hoveredCorner.join(',')}). Shots: ${output}`,
    );
  } finally {
    root.unmount();
  }
}

await checkFirstLoadFadeIn();
await checkHoverZoomAndRoundedCorners();
process.exit(0);

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { CameraReconnectRequest } from '@haus/core/transport';
import {
  CameraMediaStage,
  CameraOfflinePanel,
  type CameraReconnectPort,
} from '@haus/ui/components';
import { Box } from '@haus/ui/primitives';
import { pct, rgba, SolidMaterial } from '@haus/ui/ir';
import { encodeQrPayload } from '../../src/shared/qr.js';

export const reconnectFixture = {
  calls: [] as CameraReconnectRequest[],
  confirmed: false,
  retries: 0,
};
export const fixturePayload = 'tuyaSmart--qrLogin?token=' + 'disposable-fixture-'.repeat(18);
const port: CameraReconnectPort = {
  info: async () => ({
    cameraId: 'camera.front',
    name: 'Front Camera',
    available: false,
    provider: 'tuya',
    options: ['retry', 'qr'],
  }),
  request: async (input) => {
    reconnectFixture.calls.push(input);
    if (input.action === 'qr-state')
      return {
        loggedIn: false,
        region: 'us',
        regions: [
          { id: 'us', name: 'America' },
          { id: 'eu', name: 'Europe' },
        ],
      };
    if (input.action === 'qr-start')
      return { token: 'disposable-fixture-token', qrPayload: fixturePayload };
    return { loggedIn: reconnectFixture.confirmed };
  },
  encodeQr: encodeQrPayload,
};
export function ReconnectFixture() {
  return (
    <Box
      style={{
        layout: {
          width: pct(100),
          height: pct(100),
          position: 'relative',
        },
        material: new SolidMaterial(rgba(37, 41, 46, 1)),
      }}
    >
      <CameraMediaStage
        ready={false}
        foreground={
          <CameraOfflinePanel
            title="Front Camera"
            port={port}
            onRetry={() => {
              reconnectFixture.retries++;
            }}
          />
        }
      />
    </Box>
  );
}

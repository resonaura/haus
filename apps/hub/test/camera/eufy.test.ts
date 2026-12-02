/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DefaultCameraService } from '../../src/camera/camera.service.js';
import { CameraIntegrationService } from '../../src/camera/integration.service.js';
import { StandaloneHomeService } from '../../src/home/home.service.js';
import { EufyCameraSession } from '@haus/kitsune/native';

describe('Eufy discovery recovery', () => {
  let cameraService: DefaultCameraService;
  let homeService: StandaloneHomeService;
  let integrationService: CameraIntegrationService;

  beforeEach(() => {
    cameraService = new DefaultCameraService();
    homeService = new StandaloneHomeService();
    integrationService = new CameraIntegrationService(cameraService, homeService);
    vi.stubEnv('HAUS_DISCOVER_CAMERAS', 'true');
    vi.stubEnv('HAUS_AQARA_OUTDOOR_RTSP', '');
    vi.stubEnv('HAUS_AQARA_GUINEA_RTSP', '');
    vi.stubEnv('HAUS_TUYA_URL', '');
    vi.stubEnv('HAUS_TUYA_RTSP_BASE_URL', '');
    vi.stubEnv('HAUS_EUFY_WS_URL', '');
  });

  afterEach(() => {
    integrationService.onApplicationShutdown();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('recovers Eufy when the WebSocket starts before usable camera properties arrive', async () => {
    vi.useFakeTimers();
    vi.stubEnv('HAUS_EUFY_WS_URL', 'ws://127.0.0.1:3000');
    vi.spyOn(EufyCameraSession.prototype, 'connect').mockResolvedValue();
    const discover = vi
      .spyOn(EufyCameraSession.prototype, 'cameras')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          serial: 'T8410C0000000001',
          name: 'Side Camera',
          model: 'T8410C',
          rtspUrl: 'rtsp://127.0.0.1/fixture',
          panTilt: false,
          operating: {},
          setOperating: vi.fn(),
        },
      ]);
    await integrationService.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(homeService.listDevices()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(discover).toHaveBeenCalledTimes(2);
    expect(homeService.listDevices()).toEqual([
      expect.objectContaining({ name: 'Side Camera', availability: 'online' }),
    ]);
    expect(await cameraService.listCameras()).toEqual([
      expect.objectContaining({ name: 'Side Camera', available: true }),
    ]);
  });

  it('cancels an empty Eufy discovery retry when the Hub shuts down', async () => {
    vi.useFakeTimers();
    vi.stubEnv('HAUS_EUFY_WS_URL', 'ws://127.0.0.1:3000');
    vi.spyOn(EufyCameraSession.prototype, 'connect').mockResolvedValue();
    const discover = vi.spyOn(EufyCameraSession.prototype, 'cameras').mockResolvedValue([]);
    await integrationService.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    integrationService.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

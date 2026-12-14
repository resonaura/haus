/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import {
  isCameraReconnectRequest,
  parseCameraQrState,
  parseCameraQrChallenge,
  parseCameraQrPoll,
  type CameraReconnectInfo,
} from '@haus/core/transport';
import { AuthGuard } from '../auth/auth.guard.js';
import { ServesCapability } from '../capabilities/guard.js';
import { CAMERA_SERVICE } from './tokens.js';
import type { CameraService } from './types.js';
import { NativeCameraSources } from './control/sources.js';
import { NativeProviders } from '../providers/native.js';
import { NativeGraph } from '../providers/graph/service.js';
import { PROVIDERS_SERVICE, type IProvidersService } from '../providers/providers.controller.js';
import {
  requireCameraAdministrator,
  type CameraAccountRequest,
} from '../providers/camera/authorization.js';

/** Camera identity selects its enrolled bridge. Callers cannot redirect a QR token to another bridge. */
@Controller('api/cameras/:id/reconnect')
@ServesCapability('camera.live')
@UseGuards(AuthGuard)
export class CameraReconnectController {
  constructor(
    @Optional()
    @Inject(CAMERA_SERVICE)
    private readonly cameras?: Pick<CameraService, 'listCameras'>,
    @Optional()
    @Inject(NativeCameraSources)
    private readonly sources?: {
      rows(): readonly { bridgeId: string; value: { cameraId: string } }[];
    },
    @Optional()
    @Inject(NativeProviders)
    private readonly native?: {
      connections(): readonly { id: string; connection: { provider: string } }[];
      refresh(id: string): Promise<unknown>;
    },
    @Optional()
    @Inject(PROVIDERS_SERVICE)
    private readonly providers?: Pick<
      IProvidersService,
      'loginState' | 'loginQrStart' | 'loginQrPoll'
    >,
    @Optional() @Inject(NativeGraph) private readonly graph?: Pick<NativeGraph, 'sync'>,
  ) {}

  private async select(id: string) {
    if (!/^camera\.[a-z0-9_]+$/.test(id))
      throw new NotFoundException({ error: 'camera_not_found' });
    if (!this.cameras)
      throw new ServiceUnavailableException({ error: 'camera_service_unavailable' });
    const camera = (await this.cameras.listCameras()).find(
      (item) => item.id === id || item.aliases?.includes(id),
    );
    if (!camera) throw new NotFoundException({ error: 'camera_not_found' });
    const source = this.sources?.rows().find((row) => row.value.cameraId === camera.id);
    const bridge = source && this.native?.connections().find((row) => row.id === source.bridgeId);
    const qr =
      bridge?.connection.provider === 'tuya' &&
      Boolean(
        this.providers?.loginState && this.providers.loginQrStart && this.providers.loginQrPoll,
      );
    const info: CameraReconnectInfo = {
      cameraId: camera.id,
      name: camera.name,
      available: camera.available === true,
      options: qr ? ['retry', 'qr'] : ['retry'],
      ...(bridge ? { provider: bridge.connection.provider } : {}),
    };
    return { info, bridge, qr };
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Param('id') id: string): Promise<CameraReconnectInfo> {
    return (await this.select(id)).info;
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async perform(
    @Param('id') id: string,
    @Body() input: unknown,
    @Req() request: CameraAccountRequest,
  ): Promise<unknown> {
    if (!isCameraReconnectRequest(input))
      throw new BadRequestException({ error: 'invalid_camera_reconnect_request' });
    if (input.action !== 'retry') requireCameraAdministrator(request);
    const target = await this.select(id);
    try {
      if (input.action === 'retry') {
        if (target.bridge && this.native) {
          await this.native.refresh(target.bridge.id);
          await this.graph?.sync(target.bridge.id);
        }
        return (await this.select(target.info.cameraId)).info;
      }
      if (!target.qr || !target.bridge || !this.providers)
        throw new BadRequestException({ error: 'camera_qr_unsupported' });
      if (input.action === 'qr-state' && this.providers.loginState)
        return parseCameraQrState(await this.providers.loginState(target.bridge.id));
      if (input.action === 'qr-start' && this.providers.loginQrStart)
        return parseCameraQrChallenge(
          await this.providers.loginQrStart(target.bridge.id, input.region),
        );
      if (input.action === 'qr-poll' && this.providers.loginQrPoll) {
        const result = parseCameraQrPoll(
          await this.providers.loginQrPoll(target.bridge.id, input.token),
        );
        return {
          loggedIn: result.loggedIn,
          ...(!result.loggedIn && result.error ? { error: 'qr_login_ended' } : {}),
        };
      }
      throw new BadRequestException({ error: 'camera_qr_unsupported' });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const code = error instanceof Error ? error.message : '';
      if (['invalid_tuya_region', 'invalid_qr_token'].includes(code))
        throw new BadRequestException({ error: code });
      if (code === 'native_provider_not_found') throw new NotFoundException({ error: code });
      throw new HttpException({ error: 'camera_reconnect_unavailable' }, 502);
    }
  }
}

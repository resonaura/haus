/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  BadRequestException,
  ConflictException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DeviceCategory, HausDevice } from '@haus/core';
import type { AppCatalogCategory, AppRuntimeType } from '@haus/apps';
import { AuthGuard } from '../auth/auth.guard.js';
import {
  DeviceCommandDto,
  ExecuteAppActionDto,
  InstallStandaloneAppDto,
  MoveDeviceRoomDto,
  OperateAppDto,
  RegisterDeviceDto,
  RegisterDeviceAliasDto,
  UpdateAppDto,
} from './home.dto.js';
import { STANDALONE_HOME_SERVICE, StandaloneHomeService } from './home.service.js';
import { appActor } from './actor.js';

function resolveActorId(req: FastifyRequest & { user?: { clientId?: string } }): string {
  return req.user?.clientId ?? 'local-admin';
}

@ApiTags('Home Domain')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api')
export class HomeController {
  constructor(
    @Inject(STANDALONE_HOME_SERVICE)
    private readonly homeService: StandaloneHomeService,
  ) {}

  @Get('devices')
  @ApiOperation({ summary: 'List canonical devices in the standalone Home registry' })
  listDevices(@Query('areaId') areaId?: string) {
    return {
      devices: this.homeService.listDevices(areaId),
    };
  }

  @Post('devices/aliases')
  @HttpCode(200)
  @ApiOperation({ summary: 'Preserve an old device or endpoint reference during reconciliation' })
  async registerDeviceAlias(@Req() req: FastifyRequest, @Body() body: RegisterDeviceAliasDto) {
    appActor(req, true);
    if (!body?.alias || !body?.canonicalId || body.alias === body.canonicalId) {
      throw new BadRequestException({ error: 'invalid_device_alias' });
    }

    const devices = this.homeService.listDevices();
    const sourceDevice = devices.find((device) => device.id === body.alias);
    const targetDevice = devices.find((device) => device.id === body.canonicalId);
    if (sourceDevice && targetDevice) {
      if (
        sourceDevice.name.trim().toLowerCase() !== targetDevice.name.trim().toLowerCase() ||
        sourceDevice.manufacturer?.trim().toLowerCase() !==
          targetDevice.manufacturer?.trim().toLowerCase() ||
        sourceDevice.model?.trim().toLowerCase() !== targetDevice.model?.trim().toLowerCase()
      ) {
        throw new BadRequestException({ error: 'device_alias_identity_mismatch' });
      }
      await this.homeService.registerAlias(body.alias, body.canonicalId);
      return { alias: body.alias, canonicalId: body.canonicalId, kind: 'device' };
    }

    const endpoints = devices.flatMap((device) =>
      device.endpoints.map((endpoint) => ({ device, endpoint })),
    );
    const sourceEndpoint = endpoints.find(({ endpoint }) => endpoint.id === body.alias)?.endpoint;
    const targetEndpoint = endpoints.find(
      ({ endpoint }) => endpoint.id === body.canonicalId,
    )?.endpoint;
    if (sourceEndpoint && targetEndpoint) {
      const targetCapabilities = new Set(targetEndpoint.capabilities.map((item) => item.id));
      if (!sourceEndpoint.capabilities.some((item) => targetCapabilities.has(item.id))) {
        throw new BadRequestException({ error: 'endpoint_alias_capability_mismatch' });
      }
      await this.homeService.registerAlias(body.alias, body.canonicalId);
      return { alias: body.alias, canonicalId: body.canonicalId, kind: 'endpoint' };
    }

    if (this.homeService.getDevice(body.alias)?.id === body.canonicalId) {
      return { alias: body.alias, canonicalId: body.canonicalId, kind: 'device' };
    }
    if (this.homeService.resolveEndpointReference(body.alias) === body.canonicalId) {
      return { alias: body.alias, canonicalId: body.canonicalId, kind: 'endpoint' };
    }
    throw new NotFoundException({ error: 'device_alias_target_not_found' });
  }

  @Post('devices')
  @ApiOperation({ summary: 'Register or update a standalone device in the Home registry' })
  registerDevice(@Body() body: RegisterDeviceDto) {
    if (!body?.id || !body?.name) {
      throw new BadRequestException({ error: 'invalid_device_payload' });
    }
    const device: HausDevice = {
      id: body.id,
      source: { instanceId: 'standalone', externalId: body.id },
      name: body.name,
      category: (body.category ?? 'lighting') as DeviceCategory,
      roomId: body.roomId,
      areaId: body.areaId ?? body.roomId,
      connectivity: { protocol: 'virtual' },
      availability: body.available === false ? 'offline' : 'online',
      endpoints: body.endpoints ?? [],
      services: body.services ?? [],
    };
    return {
      device: this.homeService.registerDevice(device),
    };
  }

  @Get('states')
  @ApiOperation({ summary: 'Current state of every device endpoint in one response' })
  listStates() {
    return { states: this.homeService.listEndpointStates() };
  }

  @Get('devices/:id')
  @ApiOperation({ summary: 'Retrieve a registered device and its current endpoint states' })
  @ApiParam({ name: 'id', description: 'Device ID' })
  getDevice(@Param('id') id: string) {
    const device = this.homeService.getDevice(id);
    if (!device) {
      throw new NotFoundException({ error: 'device_not_found' });
    }
    const endpointStates: Record<string, Record<string, unknown>> = {};
    for (const ep of device.endpoints ?? []) {
      endpointStates[ep.id] = this.homeService.getEndpointState(ep.id);
    }
    return {
      device,
      endpointStates,
    };
  }

  @Delete('devices/:id')
  @ApiOperation({ summary: 'Remove a registered device from the Home registry' })
  @ApiParam({ name: 'id', description: 'Device ID' })
  removeDevice(@Param('id') id: string) {
    const removed = this.homeService.removeDevice(id);
    if (!removed) {
      throw new NotFoundException({ error: 'device_not_found' });
    }
    return { removed: true, id };
  }

  @Post('devices/:id/command')
  @HttpCode(200)
  @ApiOperation({ summary: 'Execute a command on a standalone device endpoint' })
  @ApiParam({ name: 'id', description: 'Device ID' })
  async executeDeviceCommand(@Param('id') id: string, @Body() body: DeviceCommandDto) {
    const device = this.homeService.getDevice(id);
    if (!device) {
      throw new NotFoundException({ error: 'device_not_found' });
    }
    if (!body?.endpointId || !body?.capability || !body?.command) {
      throw new BadRequestException({ error: 'invalid_command_payload' });
    }
    try {
      return await this.homeService.executeDeviceCommand(
        body.endpointId,
        body.capability,
        body.command,
        body.parameters,
      );
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (
        [
          'mqtt_command_unsupported',
          'mqtt_command_template_unsupported',
          'mqtt_endpoint_unavailable',
        ].includes(code)
      )
        throw new BadRequestException({ error: code });
      if (code === 'mqtt_endpoint_offline') throw new ConflictException({ error: code });
      throw error;
    }
  }

  @Post('devices/:id/move-room')
  @HttpCode(200)
  @ApiOperation({ summary: 'Atomically move a device to a new room and rewrite references' })
  @ApiParam({ name: 'id', description: 'Device ID' })
  async moveDeviceRoom(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: MoveDeviceRoomDto,
  ) {
    if (!body?.targetRoomId) {
      throw new BadRequestException({ error: 'invalid_move_room_payload' });
    }
    try {
      return await this.homeService.moveDeviceRoom({
        actor: { actorId: resolveActorId(req), role: 'admin' },
        deviceId: id,
        targetRoomId: body.targetRoomId,
        expectedRevision: body.expectedRevision,
        collisionPolicy: body.collisionPolicy,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'room_move_failed';
      if (msg === 'device_not_found' || msg === 'target_room_not_found') {
        throw new NotFoundException({ error: msg });
      }
      throw new BadRequestException({ error: msg });
    }
  }

  @Get('apps/catalog')
  @ApiOperation({ summary: 'List available apps and plugins from the trusted catalog' })
  async listCatalog(
    @Query('category') category?: AppCatalogCategory,
    @Query('runtimeType') runtimeType?: AppRuntimeType,
    @Query('search') search?: string,
    @Query('channel') channel?: 'stable' | 'beta',
    @Query('installed') installed?: string,
    @Query('refresh') refresh?: string,
  ) {
    const forceRefresh = refresh === 'true';
    if (forceRefresh || (search && search.trim().length >= 2)) {
      await this.homeService.appManager.catalog.syncDynamic({
        search,
        runtimeType,
        refresh: forceRefresh,
      });
    }
    return {
      entries: this.homeService.listMarketplace({
        category,
        runtimeType,
        search,
        channel,
        installed: installed === undefined ? undefined : installed === 'true',
      }),
    };
  }

  @Get('apps/catalog/:id')
  @ApiOperation({ summary: 'Get details and versions for a specific catalog entry' })
  async getCatalogEntry(@Param('id') id: string) {
    const entry = await this.homeService.appManager.catalog.resolveEntry(id);
    if (!entry) throw new NotFoundException({ error: 'catalog_entry_not_found' });
    return { entry };
  }

  @Get('apps')
  @ApiOperation({ summary: 'List installed standalone Apps and registered App drivers' })
  async listApps(@Req() req: FastifyRequest) {
    return this.homeService.listApps(appActor(req));
  }

  @Post('apps/install')
  @ApiOperation({ summary: 'Validate permissions and install a standalone App manifest' })
  async installApp(@Req() req: FastifyRequest, @Body() body: InstallStandaloneAppDto) {
    if (!body?.manifest) {
      throw new BadRequestException({ error: 'invalid_manifest_payload' });
    }
    const actor = appActor(req, true);
    try {
      return await this.homeService.installApp(
        actor,
        body.manifest,
        body.grantedPermissions ?? [],
        body.config,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'install_failed';
      throw new BadRequestException({ error: msg });
    }
  }

  @Get('apps/:id/install-progress')
  @ApiOperation({ summary: 'Get current or most recent standalone App installation progress' })
  getAppInstallProgress(@Param('id') id: string) {
    const progress = this.homeService.getAppInstallProgress(id);
    if (!progress) throw new NotFoundException({ error: 'app_install_progress_not_found' });
    return progress;
  }

  @Post('apps/:id/execute')
  @HttpCode(200)
  @ApiOperation({ summary: 'Execute start/stop/restart action on an installed App' })
  async executeApp(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: ExecuteAppActionDto,
  ) {
    const actor = appActor(req, true);
    try {
      await this.homeService.executeApp(actor, id, body.action);
      return { status: 'ok', appId: id, action: body.action };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'app_action_failed';
      if (msg === 'unknown_app') {
        throw new NotFoundException({ error: msg });
      }
      throw new BadRequestException({ error: msg });
    }
  }

  @Get('apps/:id/inspect')
  @ApiOperation({ summary: 'Inspect an installed App' })
  async inspectApp(@Req() req: FastifyRequest, @Param('id') id: string) {
    const result = await this.homeService.inspectApp(appActor(req), id);
    if (result.status === 'error' && result.reason === 'unknown_app') {
      throw new NotFoundException({ error: 'unknown_app' });
    }
    return result;
  }

  @Post('apps/:id/operate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Perform an extended operation on an installed App' })
  async operateApp(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: OperateAppDto,
  ) {
    const result = await this.homeService.operateApp(
      appActor(req, body.operation !== 'logs' && body.operation !== 'info'),
      id,
      body.operation,
      body.options,
    );
    if (result.status === 'error' && result.reason === 'unknown_app') {
      throw new NotFoundException({ error: 'unknown_app' });
    }
    return result;
  }

  @Get('apps/:id/logs/stream')
  @ApiOperation({ summary: 'Stream real-time stdout/stderr logs for an installed App via SSE' })
  async streamAppLogs(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Param('id') id: string,
    @Query('tail') tailQuery?: string,
  ): Promise<void> {
    const actor = appActor(req);
    const parsedTail = tailQuery ? Number(tailQuery) : 200;
    const tail = Number.isFinite(parsedTail)
      ? Math.max(1, Math.min(2000, Math.floor(parsedTail)))
      : 200;

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (event: string, payload: unknown) => {
      if (raw.writableEnded || raw.destroyed) return;
      raw.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const abort = new AbortController();
    const onClose = () => abort.abort();
    req.raw.once('close', onClose);
    raw.once('close', onClose);
    const keepalive = setInterval(() => {
      if (!raw.writableEnded && !raw.destroyed) raw.write(': keepalive\n\n');
    }, 15_000);
    keepalive.unref();

    send('status', { status: 'connected' });
    try {
      await this.homeService.appManager.streamAppLogs(
        actor,
        id,
        { tail },
        (line) => send('log', { line }),
        abort.signal,
      );
    } catch (err: unknown) {
      if (!abort.signal.aborted) {
        const message = err instanceof Error ? err.message : 'app_logs_unavailable';
        send('error', {
          error: /^[a-z][a-z0-9_]{0,79}$/.test(message) ? message : 'app_logs_unavailable',
        });
      }
    } finally {
      clearInterval(keepalive);
      req.raw.off('close', onClose);
      raw.off('close', onClose);
      send('status', { status: 'ended' });
      if (!raw.writableEnded && !raw.destroyed) raw.end();
    }
  }

  @Get('apps/:id/update-check')
  @ApiOperation({ summary: 'Check if an update is available for an installed App' })
  checkAppUpdate(@Param('id') id: string) {
    return this.homeService.checkAppUpdate(id);
  }

  @Get('adaptive-lighting')
  @ApiOperation({ summary: 'List Haus-managed adaptive lighting configurations' })
  listAdaptiveLighting() {
    return { configs: this.homeService.listAdaptiveLightingConfigs() };
  }

  @Post('adaptive-lighting/:endpointId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Enable, disable, or update Haus-managed adaptive lighting' })
  async updateAdaptiveLighting(
    @Req() req: FastifyRequest,
    @Param('endpointId') endpointId: string,
    @Body()
    body?: {
      enabled?: boolean;
      minKelvin?: number;
      maxKelvin?: number;
      sunriseMinutes?: number;
      sunsetMinutes?: number;
      timeZone?: string;
      adaptBrightness?: boolean;
    },
  ) {
    appActor(req, true);
    if (!body || typeof body.enabled !== 'boolean') {
      throw new BadRequestException({ error: 'invalid_adaptive_lighting_payload' });
    }
    try {
      const { enabled, ...schedulePatch } = body;
      const config = await this.homeService.setAdaptiveLighting(endpointId, enabled, schedulePatch);
      return { endpointId, config };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'adaptive_lighting_failed';
      throw new BadRequestException({ error: msg });
    }
  }

  @Post('apps/:id/update')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Perform a transactional update of an installed App to its trusted catalog version',
  })
  async updateApp(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body?: UpdateAppDto,
  ) {
    const actor = appActor(req, true);
    const result = await this.homeService.updateApp(actor, id, body?.grantedPermissions);
    if (result.status === 'error') {
      if (result.reason === 'unknown_app') {
        throw new NotFoundException({ error: 'unknown_app' });
      }
      if (result.reason === 'no_update_available') {
        throw new BadRequestException({ error: 'no_update_available' });
      }
      if (result.reason === 'reauthorization_required') {
        const missing =
          result.data && typeof result.data === 'object' && 'missingPermissions' in result.data
            ? result.data.missingPermissions
            : undefined;
        throw new BadRequestException({
          error: 'reauthorization_required',
          missingPermissions: missing,
        });
      }
      throw new BadRequestException({ error: result.reason, details: result.data });
    }
    return result;
  }
}

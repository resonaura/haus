/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Inject, Optional, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { isValidMediaSafeId, type HubMediaReceiverConfig, type IntercomMode, type ManualIdentityRule, type PlaybackProfileId } from '@haus/core/media';
import { AuthGuard } from '../auth/auth.guard.js';
import { actorFromMediaRequest as actorFromRequest, mapMediaServiceError as mapServiceError, parseRoutePcmUpload } from './media-http.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from './media.service.js';

@ApiTags('Media')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api/media')
export class MediaController {
  constructor(
    @Optional()
    @Inject(HUB_MEDIA_SERVICE)
    private readonly mediaService?: HubMediaService,
  ) {}

  private requireService(): HubMediaService {
    if (!this.mediaService) {
      throw new HttpException({ error: 'media_service_unavailable' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return this.mediaService;
  }

  @ApiOperation({
    summary: 'Get unified media inventory, Now Playing, routes, receivers, and Intercom state',
  })
  @Get('overview')
  async getOverview(@Req() req: object) {
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    return service.getFullMediaOverview(Date.now(), actor);
  }

  @ApiOperation({ summary: 'List selectable physical audio output hardware on this Hub' })
  @Get('physical-outputs')
  async listPhysicalOutputs(@Req() req: object) {
    const service = this.requireService();
    actorFromRequest(req, service);
    return { outputs: await service.listPhysicalAudioOutputs() };
  }

  @ApiOperation({ summary: 'Start a distributed or local media playback route' })
  @Post('routes')
  async startRoute(
    @Req() req: object,
    @Body()
    body: {
      sourceKind?: 'home-device' | 'client-system-audio' | 'client-media' | 'hub-input';
      sourceLabel?: string;
      destinationDeviceIds?: string[];
      groupId?: string;
      profile?: PlaybackProfileId;
      initialVolumePct?: number;
      initialMuted?: boolean;
      gainAuthority?: 'auto' | 'software-pcm';
      controllerIsRemote?: boolean;
      authLeaseTtlMs?: number;
    },
  ) {
    const service = this.requireService();
    const { actor, sessionId } = actorFromRequest(req, service);
    if (body?.destinationDeviceIds !== undefined && !Array.isArray(body.destinationDeviceIds)) {
      throw new BadRequestException({ error: 'invalid_destination_device_ids' });
    }
    try {
      return await service.startRoute({
        actor,
        clientSessionId: sessionId,
        sourceKind: body?.sourceKind ?? 'client-system-audio',
        sourceLabel: typeof body?.sourceLabel === 'string' && body.sourceLabel.trim() ? body.sourceLabel.trim().slice(0, 128) : 'Haus Audio',
        destinationDeviceIds: Array.isArray(body?.destinationDeviceIds) ? body.destinationDeviceIds : [],
        groupId: typeof body?.groupId === 'string' ? body.groupId : undefined,
        profile: body?.profile,
        ...(typeof body?.initialVolumePct === 'number' && Number.isFinite(body.initialVolumePct) ? { initialVolumePct: body.initialVolumePct } : {}),
        ...(typeof body?.initialMuted === 'boolean' ? { initialMuted: body.initialMuted } : {}),
        ...(body?.gainAuthority === 'auto' || body?.gainAuthority === 'software-pcm' ? { gainAuthority: body.gainAuthority } : {}),
        controllerIsRemote: Boolean(body?.controllerIsRemote),
        ...(typeof body?.authLeaseTtlMs === 'number' && Number.isFinite(body.authLeaseTtlMs) ? { authLeaseTtlMs: body.authLeaseTtlMs } : {}),
      });
    } catch (err: unknown) {
      mapServiceError(err);
    }
  }

  @ApiOperation({ summary: 'Ingest real PCM audio frames into an active media route' })
  @HttpCode(200)
  @Post('routes/:routeId/pcm')
  async ingestRoutePcm(
    @Req() req: object,
    @Param('routeId') routeId: string,
    @Body()
    body?: {
      samplesBase64?: string;
      channels?: number;
      ptsUs?: number;
      eof?: boolean;
    },
  ) {
    if (!isValidMediaSafeId(routeId)) {
      throw new BadRequestException({ error: 'invalid_route_id' });
    }
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    try {
      const parsed = await parseRoutePcmUpload(req, body);
      return await service.ingestRoutePcm({
        routeId,
        actor,
        interleavedFloat32: parsed.interleaved,
        channels: parsed.channels,
        ptsUs: parsed.ptsUs,
        eof: parsed.eof,
      });
    } catch (err: unknown) {
      mapServiceError(err);
    }
  }

  private async withRouteActor<T>(req: object, routeId: string, fn: (service: HubMediaService, actor: ReturnType<typeof actorFromRequest>['actor']) => Promise<T>): Promise<T> {
    if (!isValidMediaSafeId(routeId)) throw new BadRequestException({ error: 'invalid_route_id' });
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    try {
      return await fn(service, actor);
    } catch (err: unknown) {
      mapServiceError(err);
    }
  }

  @ApiOperation({ summary: 'Adjust live volume on an active media route' })
  @HttpCode(200)
  @Post('routes/:routeId/volume')
  setRouteVolume(@Req() req: object, @Param('routeId') routeId: string, @Body() body?: { volumePct?: number }) {
    if (typeof body?.volumePct !== 'number' || !Number.isFinite(body.volumePct) || body.volumePct < 0 || body.volumePct > 100) {
      throw new BadRequestException({ error: 'invalid_volume_pct' });
    }
    return this.withRouteActor(req, routeId, (s, a) => s.setRouteVolume(routeId, a, body.volumePct!));
  }

  @ApiOperation({ summary: 'Mute or unmute an active media route' })
  @HttpCode(200)
  @Post('routes/:routeId/mute')
  setRouteMute(@Req() req: object, @Param('routeId') routeId: string, @Body() body?: { muted?: boolean }) {
    if (typeof body?.muted !== 'boolean') throw new BadRequestException({ error: 'invalid_mute_flag' });
    return this.withRouteActor(req, routeId, (s, a) => s.setRouteMute(routeId, a, body.muted!));
  }

  @ApiOperation({ summary: 'Adjust individual destination volume or mute within an active route' })
  @HttpCode(200)
  @Post('routes/:routeId/endpoint-volume')
  setRouteEndpointVolume(@Req() req: object, @Param('routeId') routeId: string, @Body() body?: { deviceId?: string; volumePct?: number; muted?: boolean }) {
    if (!body?.deviceId || !isValidMediaSafeId(body.deviceId)) throw new BadRequestException({ error: 'invalid_device_id' });
    if (body.volumePct !== undefined && (typeof body.volumePct !== 'number' || !Number.isFinite(body.volumePct) || body.volumePct < 0 || body.volumePct > 100)) {
      throw new BadRequestException({ error: 'invalid_volume_pct' });
    }
    if (body.muted !== undefined && typeof body.muted !== 'boolean') throw new BadRequestException({ error: 'invalid_mute_flag' });
    return this.withRouteActor(req, routeId, (s, a) =>
      s.setRouteEndpointVolume(routeId, a, body.deviceId!, {
        ...(body.volumePct !== undefined ? { volumePct: body.volumePct } : {}),
        ...(typeof body.muted === 'boolean' ? { muted: body.muted } : {}),
      }),
    );
  }

  @ApiOperation({ summary: 'Emergency mute and stop all active media and intercom sessions' })
  @HttpCode(200)
  @Post('emergency-stop')
  emergencyStopAll(@Req() req: object) {
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    return service.emergencyStopAll(actor);
  }

  @ApiOperation({ summary: 'Stop an active media route (POST RPC alias)' })
  @HttpCode(200)
  @Post('routes/:routeId/stop')
  async stopRoutePost(@Req() req: object, @Param('routeId') routeId: string) {
    return this.handleStopRoute(req, routeId);
  }

  @ApiOperation({ summary: 'Stop an active media route' })
  @Delete('routes/:routeId')
  async stopRoute(@Req() req: object, @Param('routeId') routeId: string) {
    return this.handleStopRoute(req, routeId);
  }

  private async handleStopRoute(req: object, routeId: string) {
    if (!isValidMediaSafeId(routeId)) {
      throw new BadRequestException({ error: 'invalid_route_id' });
    }
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    try {
      const stopped = await service.stopRoute(routeId, actor);
      return { stopped, routeId };
    } catch (err: unknown) {
      mapServiceError(err);
    }
  }

  @ApiOperation({ summary: 'Update local Hub universal media receiver configuration (POST alias)' })
  @HttpCode(200)
  @Post('receiver')
  async updateReceiverPost(@Req() req: object, @Body() config: HubMediaReceiverConfig) {
    return this.handleUpdateReceiver(req, config);
  }

  @ApiOperation({ summary: 'Update local Hub universal media receiver configuration' })
  @Put('receiver')
  async updateReceiver(@Req() req: object, @Body() config: HubMediaReceiverConfig) {
    return this.handleUpdateReceiver(req, config);
  }

  private async handleUpdateReceiver(req: object, config: HubMediaReceiverConfig) {
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    try {
      return await service.updateLocalReceiverConfig(config, actor);
    } catch (err: unknown) {
      mapServiceError(err, HttpStatus.FORBIDDEN);
    }
  }

  @ApiOperation({ summary: 'Start an Intercom announcement, push-to-talk, or two-way session' })
  @Post('intercom/calls')
  startIntercom(
    @Req() req: object,
    @Body()
    body: {
      sourceEndpointId?: string;
      destinationIds?: string[];
      mode?: IntercomMode;
      explicitMicrophoneConsent?: boolean;
    },
  ) {
    const service = this.requireService();
    const { actor, sessionId } = actorFromRequest(req, service, {
      explicitMicrophoneConsent: body?.explicitMicrophoneConsent === true,
    });
    if (body?.destinationIds !== undefined && !Array.isArray(body.destinationIds)) {
      throw new BadRequestException({ error: 'invalid_intercom_destinations' });
    }
    try {
      return service.startIntercom({
        actor,
        clientSessionId: sessionId,
        sourceEndpointId: typeof body?.sourceEndpointId === 'string' && body.sourceEndpointId.trim() ? body.sourceEndpointId.trim().slice(0, 128) : 'client-local',
        destinationIds: Array.isArray(body?.destinationIds) ? body.destinationIds : [],
        mode: body?.mode ?? 'announce',
      });
    } catch (err: unknown) {
      mapServiceError(err, HttpStatus.FORBIDDEN);
    }
  }

  @ApiOperation({ summary: 'Renew push-to-talk lease heartbeat' })
  @HttpCode(200)
  @Post('intercom/calls/:callId/heartbeat')
  heartbeatIntercom(@Req() req: object, @Param('callId') callId: string, @Body() body?: { pttPressed?: boolean }) {
    if (!isValidMediaSafeId(callId)) {
      throw new BadRequestException({ error: 'invalid_call_id' });
    }
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    try {
      return {
        call: service.heartbeatIntercom(callId, actor, Boolean(body?.pttPressed)),
      };
    } catch (err: unknown) {
      mapServiceError(err, HttpStatus.FORBIDDEN);
    }
  }

  @ApiOperation({ summary: 'Stream Intercom uplink microphone PCM frame for AEC & routing' })
  @HttpCode(200)
  @Post('intercom/calls/:callId/audio')
  async pushIntercomAudio(@Req() req: object, @Param('callId') callId: string, @Body() body?: { samplesBase64?: string; referenceBase64?: string }) {
    if (!isValidMediaSafeId(callId)) {
      throw new BadRequestException({ error: 'invalid_call_id' });
    }
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    if (typeof body?.samplesBase64 !== 'string') {
      throw new BadRequestException({ error: 'missing_intercom_audio_samples' });
    }
    const micBuf = Buffer.from(body.samplesBase64, 'base64');
    if (micBuf.byteLength === 0 || micBuf.byteLength % 4 !== 0 || micBuf.byteLength > 256 * 1024) {
      throw new BadRequestException({ error: 'invalid_intercom_audio_frame' });
    }
    const mic = new Float32Array(micBuf.byteLength / 4);
    for (let i = 0; i < mic.length; i++) mic[i] = micBuf.readFloatLE(i * 4);
    let ref: Float32Array | undefined;
    if (typeof body.referenceBase64 === 'string') {
      const refBuf = Buffer.from(body.referenceBase64, 'base64');
      if (refBuf.byteLength === micBuf.byteLength) {
        ref = new Float32Array(refBuf.byteLength / 4);
        for (let i = 0; i < ref.length; i++) ref[i] = refBuf.readFloatLE(i * 4);
      }
    }
    try {
      return await service.processIntercomUplinkAudio({
        callId,
        actor,
        micSamples: mic,
        speakerReference: ref,
      });
    } catch (err: unknown) {
      mapServiceError(err, HttpStatus.FORBIDDEN);
    }
  }

  @ApiOperation({
    summary: 'Mute or unmute a participant microphone on an active Intercom session',
  })
  @HttpCode(200)
  @Post('intercom/calls/:callId/mute')
  setIntercomMuted(@Req() req: object, @Param('callId') callId: string, @Body() body?: { muted?: boolean }) {
    if (!isValidMediaSafeId(callId)) throw new BadRequestException({ error: 'invalid_call_id' });
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    try {
      return { call: service.setIntercomMuted(callId, actor, Boolean(body?.muted)) };
    } catch (err: unknown) {
      mapServiceError(err, HttpStatus.FORBIDDEN);
    }
  }

  @ApiOperation({ summary: 'End an active Intercom session (POST RPC alias)' })
  @HttpCode(200)
  @Post('intercom/calls/:callId/stop')
  endIntercomPost(@Req() req: object, @Param('callId') callId: string) {
    return this.handleEndIntercom(req, callId);
  }

  @ApiOperation({ summary: 'End an active Intercom session and restore interrupted playback' })
  @Delete('intercom/calls/:callId')
  endIntercom(@Req() req: object, @Param('callId') callId: string) {
    return this.handleEndIntercom(req, callId);
  }

  private handleEndIntercom(req: object, callId: string) {
    if (!isValidMediaSafeId(callId)) {
      throw new BadRequestException({ error: 'invalid_call_id' });
    }
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    try {
      return { ended: service.endIntercom(callId, actor), callId };
    } catch (err: unknown) {
      mapServiceError(err, HttpStatus.FORBIDDEN);
    }
  }

  @ApiOperation({ summary: 'Emergency stop: immediately terminate all active Intercom sessions' })
  @HttpCode(200)
  @Post('intercom/emergency-stop')
  emergencyStop(@Req() req: object) {
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    try {
      return { terminatedCalls: service.emergencyStopIntercom(actor) };
    } catch (err: unknown) {
      mapServiceError(err, HttpStatus.FORBIDDEN);
    }
  }

  @ApiOperation({ summary: 'Play a bounded safe channel-identification tone' })
  @HttpCode(200)
  @Post('test-tone')
  async playTestTone(@Req() req: object, @Body() body: { targetDeviceId?: string; role?: string; levelDbfs?: number }) {
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    if (!body?.targetDeviceId || !isValidMediaSafeId(body.targetDeviceId)) {
      throw new BadRequestException({ error: 'invalid_target_device_id' });
    }
    try {
      return await service.playSafeTestTone({
        actor,
        targetDeviceId: body.targetDeviceId,
        role: typeof body.role === 'string' ? body.role : 'C',
        levelDbfs: typeof body.levelDbfs === 'number' ? body.levelDbfs : -24,
      });
    } catch (err: unknown) {
      mapServiceError(err);
    }
  }

  @ApiOperation({ summary: 'Explicitly authorize a client-local nearby device for this user' })
  @HttpCode(200)
  @Post('nearby/authorize')
  authorizeNearby(@Req() req: object, @Body() body: { deviceId?: string }) {
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    if (!body?.deviceId || !isValidMediaSafeId(body.deviceId)) {
      throw new BadRequestException({ error: 'invalid_device_id' });
    }
    try {
      return service.authorizeNearbyDevice(actor, body.deviceId);
    } catch (err: unknown) {
      mapServiceError(err, HttpStatus.FORBIDDEN);
    }
  }

  @ApiOperation({ summary: 'Register an explicit manual device identity link/unlink override' })
  @HttpCode(200)
  @Post('identity-rules')
  addIdentityRule(@Req() req: object, @Body() rule: ManualIdentityRule) {
    const service = this.requireService();
    const { actor } = actorFromRequest(req, service);
    try {
      return service.addManualIdentityRule(rule, actor);
    } catch (err: unknown) {
      mapServiceError(err, HttpStatus.FORBIDDEN);
    }
  }
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  isValidMediaSafeId,
  type CalibrationCaptureMode,
  type ClockSyncSample,
  type DeviceAudioProfile,
  type PlaybackModeId,
} from '@haus/core/media';
import { AuthGuard } from '../../auth/auth.guard.js';
import { RequireCapability, ServesCapability } from '../../capabilities/guard.js';
import { HubConnectionSecurity } from '../../http/security.js';
import { HubBluetoothService } from '../bluetooth.service.js';
import { actorFromMediaRequest } from '../media-http.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from '../media.service.js';
import { validateAuthorizedClockSample } from '../sync/feedback.js';
import { resolveCalibrationOrigin } from './origin.js';
import { HubCalibrationService } from './service.js';

@ApiTags('Media Sync & Bluetooth')
@ApiBearerAuth('bearer')
@ServesCapability('media.audio.route')
@UseGuards(AuthGuard)
@Controller('api/media')
export class MediaSyncAndBluetoothController {
  private readonly acceptedClockT4ByRoute = new Map<string, Map<string, number>>();

  constructor(
    @Optional() @Inject(HUB_MEDIA_SERVICE) private readonly mediaService?: HubMediaService,
    @Optional()
    @Inject(HubBluetoothService)
    private readonly bluetoothService?: HubBluetoothService,
    @Optional()
    @Inject(HubCalibrationService)
    private readonly calibrationService?: HubCalibrationService,
    @Optional()
    @Inject(HubConnectionSecurity)
    private readonly connectionSecurity?: HubConnectionSecurity,
  ) {}

  private assertRouteControlAuthorized(req: object, routeId: string) {
    if (!isValidMediaSafeId(routeId) || !this.mediaService) {
      throw new BadRequestException({ error: 'invalid_route_id' });
    }
    const { actor } = actorFromMediaRequest(req, this.mediaService);
    const session = Reflect.get(req, 'user') as { homeId?: string } | undefined;
    const authHomeId = this.mediaService.getAuthoritativeHomeId();
    const route = this.mediaService.getActiveRouteRecord(routeId);
    const handle = this.mediaService.getRouteExecutionHandle(routeId);
    if (!handle || !route) throw new NotFoundException({ error: 'route_not_found' });
    if (actor.homeId !== authHomeId || (session?.homeId && session.homeId !== authHomeId)) {
      throw new ForbiddenException({ error: 'cross_home_access_denied' });
    }
    if (actor.role !== 'admin' && route.ownerUserId !== actor.userId) {
      throw new ForbiddenException({ error: 'unauthorized_route_observer' });
    }
    return { actor, route, handle };
  }

  @ApiOperation({ summary: 'Get real-time adaptive synchronization telemetry for an active route' })
  @Get('routes/:routeId/sync')
  getRouteSyncTelemetry(@Req() req: object, @Param('routeId') routeId: string) {
    if (!isValidMediaSafeId(routeId) || !this.mediaService)
      throw new BadRequestException({ error: 'invalid_route_id' });
    actorFromMediaRequest(req, this.mediaService);
    const handle = this.mediaService.getRouteExecutionHandle(routeId);
    if (!handle) throw new NotFoundException({ error: 'route_not_found' });
    return handle.getSyncTelemetry();
  }

  @ApiOperation({ summary: 'Change playback synchronization mode for an active route' })
  @HttpCode(200)
  @Post('routes/:routeId/sync/mode')
  setRoutePlaybackMode(
    @Req() req: object,
    @Param('routeId') routeId: string,
    @Body() body?: { mode?: PlaybackModeId },
  ) {
    if (!body?.mode) throw new BadRequestException({ error: 'invalid_playback_mode' });
    const { handle } = this.assertRouteControlAuthorized(req, routeId);
    return handle.setPlaybackMode(body.mode);
  }

  @ApiOperation({ summary: 'Update manual per-speaker lip-sync / delay offset on an active route' })
  @HttpCode(200)
  @Post('routes/:routeId/sync/offset')
  setEndpointManualOffset(
    @Req() req: object,
    @Param('routeId') routeId: string,
    @Body() body?: { deviceId?: string; offsetMs?: number },
  ) {
    if (!body?.deviceId || typeof body.offsetMs !== 'number' || !Number.isFinite(body.offsetMs)) {
      throw new BadRequestException({ error: 'invalid_offset_request' });
    }
    const { route, handle } = this.assertRouteControlAuthorized(req, routeId);
    if (!route.destinationDeviceIds.includes(body.deviceId)) {
      throw new BadRequestException({ error: 'offset_device_not_in_route' });
    }
    return handle.setEndpointManualOffset(body.deviceId, body.offsetMs);
  }

  @ApiOperation({
    summary: 'Ingest an authorized 4-timestamp clock sync sample for an active route endpoint',
  })
  @HttpCode(200)
  @Post('routes/:routeId/sync/clock')
  ingestRouteClockSample(
    @Req() req: object,
    @Param('routeId') routeId: string,
    @Body() body?: { deviceId?: string; sample?: ClockSyncSample; epoch?: number },
  ) {
    if (!isValidMediaSafeId(routeId) || !this.mediaService || !body?.deviceId || !body.sample) {
      throw new BadRequestException({ error: 'invalid_clock_sample' });
    }
    const { actor } = actorFromMediaRequest(req, this.mediaService);
    const session = Reflect.get(req, 'user') as { homeId?: string } | undefined;
    const authHomeId = this.mediaService.getAuthoritativeHomeId();
    if (session?.homeId && session.homeId !== authHomeId) {
      throw new ForbiddenException({ error: 'cross_home_clock_injection_denied' });
    }
    const route = this.mediaService.getActiveRouteRecord(routeId);
    const handle = this.mediaService.getRouteExecutionHandle(routeId);
    if (!handle || !route) throw new NotFoundException({ error: 'route_not_found' });

    let t4Map = this.acceptedClockT4ByRoute.get(routeId);
    if (!t4Map) {
      t4Map = new Map<string, number>();
      this.acceptedClockT4ByRoute.set(routeId, t4Map);
    }
    const validation = validateAuthorizedClockSample({
      actor,
      authoritativeHomeId: authHomeId,
      routeOwnerUserId: route.ownerUserId,
      routeDestinationDeviceIds: route.destinationDeviceIds,
      activeTimelineEpoch: handle.getSyncTelemetry().timelineEpoch,
      deviceId: body.deviceId,
      sample: body.sample,
      requestedEpoch: body.epoch,
      lastAcceptedT4ByEndpoint: t4Map,
    });
    if (!validation.valid) {
      if (
        validation.error === 'cross_home_clock_injection_denied' ||
        validation.error === 'unauthorized_route_clock_observer'
      ) {
        throw new ForbiddenException({ error: validation.error });
      }
      throw new BadRequestException({ error: validation.error ?? 'invalid_clock_sample' });
    }
    return handle.ingestClockSample(body.deviceId, body.sample);
  }

  @ApiOperation({
    summary: 'Get distributed Bluetooth audio adapters, devices, leases, and receiver state',
  })
  @Get('bluetooth')
  async getBluetoothOverview(@Req() req: object) {
    if (!this.mediaService || !this.bluetoothService)
      throw new NotFoundException({ error: 'bluetooth_service_unavailable' });
    actorFromMediaRequest(req, this.mediaService);
    return this.bluetoothService.refreshFromHost();
  }

  @HttpCode(200)
  @RequireCapability('media.bluetoothAudio')
  @Post('bluetooth/scan')
  async setBluetoothScan(
    @Req() req: object,
    @Body() body?: { adapterId?: string; enabled?: boolean },
  ) {
    if (!this.mediaService || !this.bluetoothService)
      throw new NotFoundException({ error: 'bluetooth_service_unavailable' });
    actorFromMediaRequest(req, this.mediaService);
    return this.bluetoothService.setDiscovery(body?.adapterId ?? 'hci0', body?.enabled !== false);
  }

  @HttpCode(200)
  @RequireCapability('media.bluetoothAudio')
  @Post('bluetooth/pair')
  async pairBluetooth(
    @Req() req: object,
    @Body() body?: { adapterId?: string; address?: string; trust?: boolean },
  ) {
    if (!this.mediaService || !this.bluetoothService || !body?.address)
      throw new BadRequestException({ error: 'invalid_bluetooth_address' });
    actorFromMediaRequest(req, this.mediaService);
    return this.bluetoothService.pairDevice({
      adapterId: body.adapterId,
      address: body.address,
      trust: body.trust,
    });
  }

  @HttpCode(200)
  @RequireCapability('media.bluetoothAudio')
  @Post('bluetooth/connect')
  async connectBluetooth(
    @Req() req: object,
    @Body() body?: { adapterId?: string; address?: string; explicitTransfer?: boolean },
  ) {
    if (!this.mediaService || !this.bluetoothService || !body?.address)
      throw new BadRequestException({ error: 'invalid_bluetooth_address' });
    actorFromMediaRequest(req, this.mediaService);
    return this.bluetoothService.connectDevice({
      adapterId: body.adapterId,
      address: body.address,
      explicitTransfer: body.explicitTransfer,
    });
  }

  @HttpCode(200)
  @RequireCapability('media.bluetoothAudio')
  @Post('bluetooth/disconnect')
  async disconnectBluetooth(
    @Req() req: object,
    @Body() body?: { adapterId?: string; address?: string },
  ) {
    if (!this.mediaService || !this.bluetoothService || !body?.address)
      throw new BadRequestException({ error: 'invalid_bluetooth_address' });
    actorFromMediaRequest(req, this.mediaService);
    return this.bluetoothService.disconnectDevice({
      adapterId: body.adapterId,
      address: body.address,
    });
  }

  @HttpCode(200)
  @RequireCapability('media.bluetoothAudio')
  @Post('bluetooth/forget')
  async forgetBluetooth(
    @Req() req: object,
    @Body() body?: { adapterId?: string; address?: string },
  ) {
    if (!this.mediaService || !this.bluetoothService || !body?.address)
      throw new BadRequestException({ error: 'invalid_bluetooth_address' });
    actorFromMediaRequest(req, this.mediaService);
    return this.bluetoothService.forgetDevice({ adapterId: body.adapterId, address: body.address });
  }

  @HttpCode(200)
  @RequireCapability('media.bluetoothAudio')
  @Post('bluetooth/receiver')
  async configureBluetoothReceiver(
    @Req() req: object,
    @Body()
    body?: {
      enabled?: boolean;
      adapterId?: string;
      acceptOnlyTrusted?: boolean;
      targetDeviceIds?: string[];
    },
  ) {
    if (!this.mediaService || !this.bluetoothService)
      throw new NotFoundException({ error: 'bluetooth_service_unavailable' });
    actorFromMediaRequest(req, this.mediaService);
    return this.bluetoothService.configureReceiver(body ?? {});
  }

  @HttpCode(200)
  @RequireCapability('media.bluetoothAudio')
  @Post('bluetooth/receiver/discoverable')
  async openBluetoothDiscoverableWindow(
    @Req() req: object,
    @Body() body?: { timeoutSec?: number },
  ) {
    if (!this.mediaService || !this.bluetoothService)
      throw new NotFoundException({ error: 'bluetooth_service_unavailable' });
    actorFromMediaRequest(req, this.mediaService);
    return this.bluetoothService.enableReceiverPairingWindow(body?.timeoutSec ?? 60);
  }

  @ApiOperation({
    summary: 'Create a cross-device acoustic calibration session (desktop/mobile/QR browser)',
  })
  @RequireCapability('media.audio.calibration')
  @Post('calibration/sessions')
  createCalibrationSession(
    @Req() req: object,
    @Body()
    body?: {
      routeId?: string;
      captureMode?: CalibrationCaptureMode;
      listeningPositionId?: string;
      publicOrigin?: string;
      deviceIds?: string[];
      trialsPerSpeaker?: number;
    },
  ) {
    if (!this.mediaService || !this.calibrationService)
      throw new NotFoundException({ error: 'calibration_service_unavailable' });
    actorFromMediaRequest(req, this.mediaService);
    const devices = this.mediaService.listReconciledDevices();
    const hubId = this.bluetoothService?.getHubId() ?? 'hub-standalone-01';
    const wantedIds =
      Array.isArray(body?.deviceIds) && body.deviceIds.length > 0 ? body.deviceIds : undefined;
    const matched = wantedIds
      ? devices.filter((d) => wantedIds.includes(d.id))
      : devices.slice(0, 6);

    const targets = matched.map((dev) => {
      const ep =
        dev.endpoints.find((e) => e.protocol === dev.preferredProtocol) ?? dev.endpoints[0];
      const protocol = ep?.protocol ?? dev.preferredProtocol;
      return {
        physicalDeviceId: dev.id,
        endpointId: ep?.endpointId ?? `${dev.id}:default`,
        label: dev.name,
        protocol,
        hubId,
        audioBackend:
          protocol === 'physical' || protocol === 'bluetooth'
            ? ('coreaudio' as const)
            : ('network-protocol' as const),
        bluetoothProfile: protocol === 'bluetooth' ? ('a2dp' as const) : ('none' as const),
        codec: protocol === 'bluetooth' ? 'aac' : 'pcm-f32le',
        sampleRate: 48_000,
        channelLayout: '2.0' as const,
      };
    });
    if (targets.length === 0)
      throw new BadRequestException({ error: 'no_calibration_speakers_selected' });

    const baselineCompensationByEndpoint = new Map<string, number>();
    if (body?.routeId) {
      const { handle } = this.assertRouteControlAuthorized(req, body.routeId);
      for (const ep of handle.getSyncTelemetry().endpoints) {
        baselineCompensationByEndpoint.set(ep.endpointId, ep.compensationDelayMs);
      }
    }
    const browserHttps = this.connectionSecurity?.browserHttps();
    const resolvedOrigin = resolveCalibrationOrigin(
      req,
      body?.publicOrigin,
      browserHttps ? { port: browserHttps.port, selfSigned: browserHttps.selfSigned } : undefined,
    );

    return this.calibrationService.coordinator.createSession({
      routeId: body?.routeId,
      captureMode: body?.captureMode ?? 'mobile-browser',
      listeningPositionId: body?.listeningPositionId,
      publicOrigin: resolvedOrigin.origin,
      selfSignedTls: resolvedOrigin.selfSignedTls,
      certificateDownloadUrl: resolvedOrigin.certificateDownloadUrl,
      targets,
      baselineCompensationByEndpoint,
      trialsPerSpeaker: body?.trialsPerSpeaker,
    }).snapshot;
  }

  @ApiOperation({ summary: 'List Hub-persisted mono/stereo/multichannel device audio profiles' })
  @Get('device-profiles')
  async listDeviceProfiles(@Req() req: object) {
    if (!this.mediaService) throw new NotFoundException({ error: 'media_service_unavailable' });
    actorFromMediaRequest(req, this.mediaService);
    return { profiles: await this.mediaService.getDeviceProfiles() };
  }

  @ApiOperation({ summary: 'Persist a mono/stereo/multichannel device audio profile on the Hub' })
  @HttpCode(200)
  @Post('device-profiles')
  async saveDeviceProfile(@Req() req: object, @Body() body?: Partial<DeviceAudioProfile>) {
    if (!this.mediaService) throw new NotFoundException({ error: 'media_service_unavailable' });
    const { actor } = actorFromMediaRequest(req, this.mediaService);
    if (!body?.deviceId || !isValidMediaSafeId(body.deviceId)) {
      throw new BadRequestException({ error: 'invalid_device_id' });
    }
    try {
      return await this.mediaService.upsertDeviceProfile(
        {
          deviceId: body.deviceId,
          channelMode: body.channelMode ?? 'auto',
          ...(body.channelCount !== undefined ? { channelCount: body.channelCount } : {}),
          ...(body.gainTrimDb !== undefined ? { gainTrimDb: body.gainTrimDb } : {}),
          ...(body.delayOffsetMs !== undefined ? { delayOffsetMs: body.delayOffsetMs } : {}),
          ...(body.physicalOutputId ? { physicalOutputId: body.physicalOutputId } : {}),
          updatedAt: Date.now(),
        },
        actor,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'device_profile_save_failed';
      if (msg.includes('denied') || msg.includes('unauthorized')) {
        throw new ForbiddenException({ error: msg });
      }
      throw new BadRequestException({ error: msg });
    }
  }

  @Get('calibration/profiles')
  listCalibrationProfiles(@Req() req: object) {
    if (!this.mediaService) throw new NotFoundException({ error: 'media_service_unavailable' });
    actorFromMediaRequest(req, this.mediaService);
    return { profiles: this.bluetoothService?.listExtendedCalibrationProfiles() ?? [] };
  }
}

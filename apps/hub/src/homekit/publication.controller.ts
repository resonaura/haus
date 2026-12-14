/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsArray, IsNumber, IsOptional, IsString } from 'class-validator';
import { AuthGuard } from '../auth/auth.guard.js';
import { ServesCapability } from '../capabilities/guard.js';
import { HomeKitPublicationService } from './publication.service.js';

export class AddBridgeDeviceDto {
  @IsString()
  deviceId!: string;
}

export class SelectBridgeDevicesDto {
  @IsArray()
  @IsString({ each: true })
  deviceIds!: string[];
}

export class CreateHomeKitBridgeDto {
  @IsString()
  name!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  deviceIds?: string[];
}

export class UpdateHomeKitBridgeDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  deviceIds?: string[];
}

export class ReauthorizeControllersDto {
  @IsArray()
  @IsString({ each: true })
  allowedControllerIds!: string[];
}

export class PublishStandaloneCameraDto {
  @IsOptional()
  @IsNumber()
  port?: number;
}

@ApiTags('Apple Home Publishing')
@ApiBearerAuth('bearer')
@ServesCapability('protocol.homekit.bridge')
@UseGuards(AuthGuard)
@Controller('api/homekit/publication')
export class HomeKitPublicationController {
  constructor(private readonly publicationService: HomeKitPublicationService) {}

  @Get('bridges')
  @ApiOperation({
    summary: 'List all Apple Home bridges, compatible devices, and suggested bridge groups',
  })
  listBridgesWorkspace() {
    return this.publicationService.getBridgesWorkspace();
  }

  @Post('bridges')
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a named Apple Home bridge with selected accessories' })
  async createBridge(@Body() body: CreateHomeKitBridgeDto) {
    if (!body?.name || typeof body.name !== 'string') {
      throw new BadRequestException({ error: 'invalid_bridge_name' });
    }
    try {
      const bridge = await this.publicationService.createBridge({
        name: body.name,
        deviceIds: body.deviceIds,
      });
      return { status: 'created', bridge };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'failed_to_create_bridge';
      throw new BadRequestException({ error: msg });
    }
  }

  @Patch('bridges/:bridgeId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rename an Apple Home bridge or update its bridged accessories' })
  async updateBridge(@Param('bridgeId') bridgeId: string, @Body() body: UpdateHomeKitBridgeDto) {
    try {
      const bridge = await this.publicationService.updateBridge(bridgeId, {
        name: body?.name,
        deviceIds: body?.deviceIds,
      });
      return { status: 'updated', bridge };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'failed_to_update_bridge';
      if (msg.startsWith('Bridge not found:')) {
        throw new NotFoundException({ error: msg });
      }
      throw new BadRequestException({ error: msg });
    }
  }

  @Post('bridges/:bridgeId/reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reset pairing credentials for a specific Apple Home bridge' })
  async resetNamedBridge(@Param('bridgeId') bridgeId: string) {
    try {
      const bridge = await this.publicationService.resetNamedBridge(bridgeId);
      return { status: 'reset', bridge };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'failed_to_reset_bridge';
      if (msg.startsWith('Bridge not found:')) {
        throw new NotFoundException({ error: msg });
      }
      throw new BadRequestException({ error: msg });
    }
  }

  @Delete('bridges/:bridgeId')
  @ApiOperation({ summary: 'Delete an Apple Home bridge and unbridge its accessories' })
  async deleteBridge(@Param('bridgeId') bridgeId: string) {
    const removed = await this.publicationService.deleteBridge(bridgeId);
    return { removed, bridgeId };
  }

  @Get('bridge')
  @ApiOperation({ summary: 'Get Haus HAP bridge publication and pairing status' })
  getBridge() {
    return {
      bridge: this.publicationService.getBridgeSetup(),
      devices: this.publicationService.getBridgedDevices(),
    };
  }

  @Get('bridge/suggestions')
  @ApiOperation({ summary: 'Suggest Apple Home bridges from compatible devices by integration' })
  listBridgeSuggestions() {
    return { suggestions: this.publicationService.getBridgeSuggestions() };
  }

  @Post('bridge/devices')
  @HttpCode(200)
  @ApiOperation({ summary: 'Add a device to the Haus HAP bridge' })
  async addBridgeDevice(@Body() body: AddBridgeDeviceDto) {
    if (!body?.deviceId) {
      throw new BadRequestException({ error: 'missing_device_id' });
    }
    try {
      const summary = await this.publicationService.addDeviceToBridge(body.deviceId);
      return { status: 'bridged', summary };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'failed_to_bridge_device';
      throw new BadRequestException({ error: msg });
    }
  }

  @Delete('bridge/devices/:deviceId')
  @ApiOperation({ summary: 'Remove a device from the Haus HAP bridge' })
  async removeBridgeDevice(@Param('deviceId') deviceId: string) {
    const removed = await this.publicationService.removeDeviceFromBridge(deviceId);
    return { removed, deviceId };
  }

  @Post('bridge/select')
  @HttpCode(200)
  @ApiOperation({ summary: 'Audit and select devices for the Haus HAP bridge' })
  async selectBridgeDevices(@Body() body: SelectBridgeDevicesDto) {
    if (!Array.isArray(body?.deviceIds)) {
      throw new BadRequestException({ error: 'invalid_device_ids_array' });
    }
    const report = await this.publicationService.selectBridgeDevices(body.deviceIds);
    return { report, devices: this.publicationService.getBridgedDevices() };
  }

  @Post('bridge/reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reset bridge pairing credentials and set discoverable' })
  async resetBridge() {
    const bridge = await this.publicationService.resetBridgePairing();
    return { status: 'reset', bridge };
  }

  @Post('bridge/reauthorize')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reauthorize controllers and revoke stale pairings' })
  async reauthorizeBridge(@Body() body: ReauthorizeControllersDto) {
    if (!Array.isArray(body?.allowedControllerIds)) {
      throw new BadRequestException({ error: 'invalid_allowed_controller_ids' });
    }
    const bridge = await this.publicationService.reauthorizeBridge(body.allowedControllerIds);
    return { status: 'reauthorized', bridge };
  }

  @Get('accessories')
  @ApiOperation({ summary: 'List all published accessories (bridge and standalone)' })
  listAccessories() {
    return { accessories: this.publicationService.listPublishedAccessories() };
  }

  @Get('devices/:deviceId/mapping')
  @ApiOperation({
    summary: 'Inspect device HAP service/characteristic mapping and unsupported capabilities',
  })
  async getDeviceMapping(@Param('deviceId') deviceId: string) {
    try {
      const mapping = await this.publicationService.getDeviceMapping(deviceId);
      return { mapping };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'device_mapping_failed';
      throw new NotFoundException({ error: msg });
    }
  }

  @Post('standalone/:deviceId')
  @HttpCode(200)
  @ApiOperation({ summary: 'Publish camera as a standalone HAP accessory' })
  async publishStandaloneCamera(
    @Param('deviceId') deviceId: string,
    @Body() body: PublishStandaloneCameraDto,
  ) {
    try {
      const identity = await this.publicationService.publishStandaloneCamera(deviceId, body?.port);
      const setup = this.publicationService.getStandaloneSetupData(deviceId);
      return { status: 'published', identity, setup };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'standalone_publish_failed';
      throw new BadRequestException({ error: msg });
    }
  }

  @Delete('standalone/:id')
  @ApiOperation({ summary: 'Unpublish standalone accessory' })
  async unpublishStandalone(@Param('id') id: string) {
    const unpublished = await this.publicationService.unpublishStandalone(id);
    return { unpublished, id };
  }

  @Post('standalone/:id/reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reset standalone accessory pairing and cycle credentials' })
  async resetStandalone(@Param('id') id: string) {
    try {
      const setup = await this.publicationService.resetStandalonePairing(id);
      return { status: 'reset', setup };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'standalone_reset_failed';
      throw new BadRequestException({ error: msg });
    }
  }

  @Post('standalone/:id/reauthorize')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reauthorize controllers for standalone accessory' })
  async reauthorizeStandalone(@Param('id') id: string, @Body() body: ReauthorizeControllersDto) {
    if (!Array.isArray(body?.allowedControllerIds)) {
      throw new BadRequestException({ error: 'invalid_allowed_controller_ids' });
    }
    try {
      const identity = await this.publicationService.reauthorizeStandalone(
        id,
        body.allowedControllerIds,
      );
      return { status: 'reauthorized', identity };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'standalone_reauthorize_failed';
      throw new BadRequestException({ error: msg });
    }
  }
}

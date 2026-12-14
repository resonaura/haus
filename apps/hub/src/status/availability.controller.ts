/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard.js';

/**
 * Recording-service availability for camera viewers. Desktop hosts answer this locally for an
 * HA add-on; a client connected straight to the Hub asks the Hub, which is the service itself.
 */
@ApiTags('System')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api/availability')
export class AvailabilityController {
  @ApiOperation({ summary: 'Report that this Hub hosts the recording service' })
  @ApiResponse({ status: 200, description: 'Recording service availability' })
  @Get()
  availability() {
    return { installed: true, slug: 'haus-hub', state: 'started', hub: true } as const;
  }
}

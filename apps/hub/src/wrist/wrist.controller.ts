/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { ClientSession } from '@haus/core/auth';
import type { WristGlance, WristReceipt, WristSource } from '@haus/core/wrist';
import type { FastifyRequest } from 'fastify';
import { AuthGuard } from '../auth/auth.guard.js';
import { WristService } from './wrist.service.js';

type SignedIn = FastifyRequest & { readonly session?: ClientSession };

@ApiTags('Watches')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api/wrist')
export class WristController {
  constructor(private readonly wrist: WristService) {}

  @Get()
  @ApiOperation({ summary: 'A small picture of the home for a watch, with what a tap does' })
  async glance(@Req() request: SignedIn): Promise<WristGlance> {
    const glance = (await this.source(request)).glance();
    if (!glance) throw new ServiceUnavailableException({ error: 'home_not_ready' });
    return glance;
  }

  @Post('orders')
  @HttpCode(200)
  @ApiOperation({ summary: 'Carry out one tap or turn of a watch, at most once' })
  async order(@Req() request: SignedIn, @Body() body: unknown): Promise<WristReceipt> {
    const receipt = await (await this.source(request)).desk.take(body);
    if (!receipt) throw new BadRequestException({ error: 'invalid_order' });
    return receipt;
  }

  @Get('orders/:id')
  @ApiOperation({ summary: 'What became of an order whose answer did not arrive' })
  @ApiParam({ name: 'id', description: 'The number that the watch gave the order' })
  async about(@Req() request: SignedIn, @Param('id') id: string): Promise<WristReceipt> {
    return (await this.source(request)).desk.about(id);
  }

  private source(request: SignedIn): Promise<WristSource> {
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1]?.trim();
    // A browser signs in with a cookie. It has a whole app and needs no picture for a wrist.
    if (!request.session || !token)
      throw new ForbiddenException({ error: 'watch_session_required' });
    return this.wrist.of(request.session, token);
  }
}

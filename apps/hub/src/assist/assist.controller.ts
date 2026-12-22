/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  parseAssistOffer,
  type AssistClient,
  type AssistGrant,
  type AssistJob,
  type AssistStatus,
  type Refused,
} from '@haus/core/assist';
import type { ClientSession } from '@haus/core/auth';
import type { FastifyRequest } from 'fastify';
import { AuthGuard } from '../auth/auth.guard.js';
import { AssistService } from './assist.service.js';

type SignedIn = FastifyRequest & { readonly session?: ClientSession };

/** Members of the home may help it. Guests and other hubs may not. */
function helperOf(request: SignedIn): AssistClient {
  const session = request.session;
  if (!session || (session.clientRole !== 'admin' && session.clientRole !== 'member'))
    throw new ForbiddenException({ error: 'assist_not_allowed' });
  return {
    clientId: session.clientId,
    name: session.clientName,
    role: session.clientRole,
    homeId: session.homeId,
  };
}

function administrator(request: SignedIn): void {
  if (request.session?.clientRole !== 'admin')
    throw new ForbiddenException({ error: 'administrator_required' });
}

function fenceOf(body: { readonly fence?: unknown } | undefined): number {
  const fence = body?.fence;
  if (typeof fence !== 'number' || !Number.isInteger(fence))
    throw new BadRequestException({ error: 'fence_required' });
  return fence;
}

@ApiTags('Helpers')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard)
@Controller('api/assist')
export class AssistController {
  constructor(private readonly assist: AssistService) {}

  @Get()
  @ApiOperation({ summary: 'Whether clients may help this hub, who does, and what they did' })
  status(@Req() request: SignedIn): Promise<AssistStatus> {
    helperOf(request);
    return this.assist.status(request.session?.clientRole === 'admin');
  }

  @Patch()
  @ApiOperation({ summary: 'Let clients help this hub, or stop it' })
  async allow(
    @Req() request: SignedIn,
    @Body() body?: { readonly allowed?: unknown },
  ): Promise<AssistStatus> {
    administrator(request);
    if (typeof body?.allowed !== 'boolean')
      throw new BadRequestException({ error: 'allowed_required' });
    await this.assist.allow(body.allowed);
    return this.assist.status(true);
  }

  @Post('offer')
  @HttpCode(200)
  @ApiOperation({ summary: 'Offer the help of this client, for a short time' })
  offer(@Req() request: SignedIn, @Body() body: unknown): Promise<AssistGrant | Refused> {
    const client = helperOf(request);
    const offer = parseAssistOffer(body);
    if (!offer) throw new BadRequestException({ error: 'offer_invalid' });
    return this.assist.offer(client, offer);
  }

  @Delete('offer')
  @ApiOperation({ summary: 'Stop helping' })
  stop(@Req() request: SignedIn): { readonly ok: true } {
    this.assist.withdraw(helperOf(request).clientId);
    return { ok: true };
  }

  @Delete('helpers/:clientId')
  @ApiOperation({ summary: 'Stop a client from helping until all are allowed anew' })
  async remove(
    @Req() request: SignedIn,
    @Param('clientId') clientId: string,
  ): Promise<{ readonly ok: true }> {
    administrator(request);
    await this.assist.stop(clientId);
    return { ok: true };
  }

  @Post('jobs/claim')
  @HttpCode(200)
  @ApiOperation({ summary: 'Take the next piece of work' })
  async claim(
    @Req() request: SignedIn,
  ): Promise<Refused | { readonly job: AssistJob | undefined }> {
    const claimed = await this.assist.claim(helperOf(request).clientId);
    return claimed && 'refused' in claimed ? claimed : { job: claimed };
  }

  @Post('jobs/:jobId/renew')
  @HttpCode(200)
  @ApiOperation({ summary: 'Go on with a piece of work' })
  renew(
    @Req() request: SignedIn,
    @Param('jobId') jobId: string,
    @Body() body?: { readonly fence?: unknown },
  ): Promise<AssistJob | Refused> {
    return this.assist.renew(helperOf(request).clientId, jobId, fenceOf(body));
  }

  @Post('jobs/:jobId/release')
  @HttpCode(200)
  @ApiOperation({ summary: 'Give a piece of work back' })
  async release(
    @Req() request: SignedIn,
    @Param('jobId') jobId: string,
    @Body() body?: { readonly fence?: unknown },
  ): Promise<Refused | { readonly ok: true }> {
    const refused = await this.assist.release(helperOf(request).clientId, jobId, fenceOf(body));
    return refused ?? { ok: true };
  }

  @Post('jobs/:jobId/output')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send back what a piece of work found' })
  complete(
    @Req() request: SignedIn,
    @Param('jobId') jobId: string,
    @Body() body?: { readonly fence?: unknown; readonly output?: unknown },
  ): Promise<Refused | { readonly count: number }> {
    return this.assist.complete(helperOf(request).clientId, jobId, fenceOf(body), body?.output);
  }
}

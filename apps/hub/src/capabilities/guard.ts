/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  applyDecorators,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { admitWorkload, type CapabilityId } from '@haus/core/capabilities';
import { HUB_CAPABILITIES, type HubCapabilitySource } from './tokens.js';

const REQUIRED = 'haus:capabilities';

/** Mark a handler or controller as serving these capabilities (Phase 78 §50.2). */
export const RequireCapability = (...ids: CapabilityId[]) => SetMetadata(REQUIRED, ids);

/**
 * Declares the capabilities a controller or handler serves and enforces them. Place it above
 * `@UseGuards(AuthGuard)` so authentication runs first; a handler-level `@RequireCapability`
 * replaces the controller's list for that handler.
 */
export const ServesCapability = (...ids: CapabilityId[]) =>
  applyDecorators(RequireCapability(...ids), UseGuards(CapabilityGuard));

/**
 * Server-side enforcement: a request for a capability this Hub cannot serve is refused with a
 * typed 409 naming what is missing and, when one cluster Hub serves all of it, where to go.
 * Without a mounted capability source (isolated module tests) every request is admitted.
 */
@Injectable()
export class CapabilityGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Optional() @Inject(HUB_CAPABILITIES) private readonly source?: HubCapabilitySource,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<CapabilityId[] | undefined>(REQUIRED, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required?.length) return true;
    if (!this.source) {
      // Fail-closed in production so a misconfiguration cannot silently bypass capability enforcement (§17).
      if (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') return true;
      throw new HttpException(
        { error: 'capability_source_unavailable', missing: required },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const manifest = this.source.manifest();
    const admission = admitWorkload(manifest, required);
    if (admission.admitted) return true;
    throw new HttpException(
      {
        error: 'capability_unavailable',
        missing: admission.missing,
        ...(admission.delegateTo ? { delegateTo: admission.delegateTo } : {}),
        revision: manifest.revision,
      },
      HttpStatus.CONFLICT,
    );
  }
}

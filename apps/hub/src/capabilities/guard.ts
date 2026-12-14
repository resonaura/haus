/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { admitWorkload, type CapabilityId } from '@haus/core/capabilities';
import { HUB_CAPABILITIES, type HubCapabilitySource } from './tokens.js';

const REQUIRED = 'haus:capabilities';

/** Mark a handler or controller as serving these capabilities (Phase 78 §50.3). */
export const RequireCapability = (...ids: CapabilityId[]) => SetMetadata(REQUIRED, ids);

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
    if (!required?.length || !this.source) return true;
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

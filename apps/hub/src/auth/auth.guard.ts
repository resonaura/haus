/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  Injectable,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Optional,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { HubAuthService } from './service.js';
import { HUB_AUTH_SERVICE } from './tokens.js';
import { HubWebSessionService } from './web-session.js';

/** Who does not run the home sets nothing up in it and removes nothing, as on a Haus Nano. */
function assertMaySetUp(request: FastifyRequest, session: { readonly clientRole?: string }): void {
  if (session.clientRole !== 'member' && session.clientRole !== 'guest') return;
  if (request.method === 'GET' || request.method === 'HEAD') return;
  // The pattern of the route, which does not change with how somebody spells the address.
  const route = request.routeOptions?.url ?? request.url ?? '';
  if (route.startsWith('/api/commissioning/'))
    throw new HttpException({ error: 'admin_required' }, HttpStatus.FORBIDDEN);
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Optional()
    @Inject(HUB_AUTH_SERVICE)
    private readonly authService?: HubAuthService,
    @Optional()
    private readonly webSessions?: HubWebSessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const authHeader = request.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (!token) {
        throw new HttpException({ error: 'authentication_required' }, HttpStatus.UNAUTHORIZED);
      }

      if (!this.authService) {
        throw new HttpException({ error: 'auth_service_unavailable' }, HttpStatus.UNAUTHORIZED);
      }

      const session = await this.authService.authenticate(token);
      if (!session) {
        throw new HttpException({ error: 'invalid_credentials' }, HttpStatus.UNAUTHORIZED);
      }
      assertMaySetUp(request, session);
      (request as FastifyRequest & { user: unknown; session?: unknown }).user = session;
      (request as FastifyRequest & { user: unknown; session?: unknown }).session = session;
      return true;
    }

    if (!authHeader && this.webSessions) {
      const session = this.webSessions.authenticateHttpRequest(request);
      if (session) {
        assertMaySetUp(request, session);
        (request as FastifyRequest & { user: unknown; session?: unknown }).user = session;
        (request as FastifyRequest & { user: unknown; session?: unknown }).session = session;
        return true;
      }
    }

    throw new HttpException({ error: 'authentication_required' }, HttpStatus.UNAUTHORIZED);
  }
}

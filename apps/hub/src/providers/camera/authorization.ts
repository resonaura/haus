/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { ForbiddenException } from '@nestjs/common';
export interface CameraAccountRequest {
  readonly session?: { readonly clientRole?: string };
}
export function requireCameraAdministrator(request: CameraAccountRequest): void {
  if (request.session?.clientRole !== 'admin')
    throw new ForbiddenException({ error: 'administrator_required' });
}

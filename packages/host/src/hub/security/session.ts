/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { NativeSession } from '../../../shared/native';
import type { HubSecuritySnapshot } from '@haus/core/hub';

export function createHubNativeSession(
  url: string,
  name: string,
  security: HubSecuritySnapshot,
): NativeSession {
  return { url, name, kind: 'haus-hub', ...security };
}

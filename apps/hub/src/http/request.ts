/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { IncomingMessage } from 'node:http';
import { TLSSocket } from 'node:tls';

/** True when the request arrived over TLS (direct TLS socket or an encrypted upgrade). */
export function isIncomingRequestSecure(req: IncomingMessage): boolean {
  const socket = req.socket as { encrypted?: boolean } | undefined;
  return socket instanceof TLSSocket || socket?.encrypted === true;
}

/** First value of a request header, case-insensitively. */
export function readRequestHeader(req: IncomingMessage, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()];
  if (typeof val === 'string') return val;
  if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
  return undefined;
}

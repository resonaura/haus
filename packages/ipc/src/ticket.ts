/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { SecureHttpClient } from './http.js';
import type { TerminalAccessCredentials } from './errors.js';

/** Ticket and upgrade authenticate the same origin and certificate before sending credentials. */
export async function fetchTerminalTicket(
  origin: string,
  access: TerminalAccessCredentials,
  init: RequestInit,
  injected?: typeof fetch,
) {
  const secure =
    origin.startsWith('https:') && !injected
      ? new SecureHttpClient({
          origin,
          ca: access.tls?.ca,
          expectedFingerprint256: access.tls?.expectedFingerprint256,
        })
      : undefined;
  try {
    const response = await (injected ?? secure?.fetch ?? fetch)(
      `${origin}/api/servers/terminal/ticket`,
      init,
    );
    return { ok: response.ok, status: response.status, text: await response.text() };
  } finally {
    secure?.close();
  }
}

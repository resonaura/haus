/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Asks the hub, with what a browser of 2011 has: no `fetch`, no promises and no live channel, whose
 * protocol came later than some of these TVs. The hub sees the same session that any browser has.
 */
export type Done = (status: number, body: unknown) => void;

const TOO_LONG_MS = 10000;
/** Proves to the hub that a change comes from this page. The hub gives it with the session. */
let proof = '';

export function useProof(next: unknown): void {
  if (typeof next === 'string') proof = next;
}

export function ask(method: 'GET' | 'POST', path: string, body: unknown, done: Done): void {
  const request = new XMLHttpRequest();
  let open = true;
  const end = (status: number, answer: unknown) => {
    if (!open) return;
    open = false;
    clearTimeout(timer);
    done(status, answer);
  };
  const timer = setTimeout(() => {
    end(0, undefined);
    request.abort();
  }, TOO_LONG_MS);
  request.open(method, path, true);
  request.setRequestHeader('x-haus-client', '1');
  if (method === 'POST') {
    request.setRequestHeader('Content-Type', 'application/json');
    if (proof) request.setRequestHeader('x-haus-csrf', proof);
  }
  request.onreadystatechange = () => {
    if (request.readyState !== 4) return;
    let answer: unknown;
    try {
      answer = JSON.parse(request.responseText);
    } catch {
      // An answer without content, or none at all. The number says which.
    }
    end(request.status, answer);
  };
  request.send(method === 'POST' ? JSON.stringify(body || {}) : null);
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Chromium 66 has these. `whatwg-fetch` looks for them when it is loaded, so they come before it. */
class OldAbortSignal {
  aborted = false;
  reason: unknown;
  onabort: ((event: Event) => void) | null = null;
  private readonly target = document.createElement('i');

  addEventListener(type: string, listener: EventListener): void {
    this.target.addEventListener(type, listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.target.removeEventListener(type, listener);
  }

  dispatchEvent(event: Event): boolean {
    return this.target.dispatchEvent(event);
  }

  throwIfAborted(): void {
    if (this.aborted) throw this.reason;
  }
}

class OldAbortController {
  readonly signal = new OldAbortSignal();

  abort(reason: unknown = new DOMException('This was stopped.', 'AbortError')): void {
    const { signal } = this;
    if (signal.aborted) return;
    signal.aborted = true;
    signal.reason = reason;
    const event = document.createEvent('Event');
    event.initEvent('abort', false, false);
    signal.onabort?.(event);
    signal.dispatchEvent(event);
  }
}

if (!('AbortController' in window)) {
  Object.assign(window, { AbortController: OldAbortController, AbortSignal: OldAbortSignal });
}

export {};

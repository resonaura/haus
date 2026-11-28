/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Drain live decoding independently of presentation; retain at most one complete pending frame. */
export async function* latestFrames<T>(
  source: AsyncIterable<T>,
  signal: AbortSignal,
  stop: () => void,
): AsyncGenerator<T> {
  let pending: { value: T } | undefined;
  let finished = false;
  let failure: { error: unknown } | undefined;
  let wake: (() => void) | undefined;
  const notify = () => {
    wake?.();
    wake = undefined;
  };
  const draining = (async () => {
    try {
      for await (const value of source) {
        if (signal.aborted) break;
        pending = { value };
        notify();
      }
    } catch (error) {
      failure = { error };
    } finally {
      finished = true;
      notify();
    }
  })();
  signal.addEventListener('abort', notify, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      if (pending) {
        const { value } = pending;
        pending = undefined;
        yield value;
      } else if (finished) {
        if (failure) throw failure.error;
        return;
      } else {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    }
  } finally {
    stop();
    signal.removeEventListener('abort', notify);
    await draining;
  }
}

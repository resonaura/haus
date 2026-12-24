/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** After this long away the session and the state of the home are asked for again. */
const STALE_MS = 30_000;

/**
 * A TV stops the app when somebody goes to another one or switches the TV off, and later goes on
 * with it. Nothing plays meanwhile, and what is old is asked for again.
 */
export function followScreen(
  handlers: { readonly onAway: () => void; readonly onStale: () => void },
  page: Document = document,
  now: () => number = Date.now,
): () => void {
  let left: number | undefined;
  let paused: readonly HTMLVideoElement[] = [];
  const follow = () => {
    if (page.hidden) {
      if (left !== undefined) return;
      left = now();
      paused = [...page.querySelectorAll('video')].filter((video) => !video.paused);
      for (const video of paused) video.pause();
      handlers.onAway();
      return;
    }
    const away = left === undefined ? 0 : now() - left;
    left = undefined;
    if (away >= STALE_MS) handlers.onStale();
    else for (const video of paused) void video.play().catch(() => undefined);
    paused = [];
  };
  page.addEventListener('visibilitychange', follow);
  return () => page.removeEventListener('visibilitychange', follow);
}

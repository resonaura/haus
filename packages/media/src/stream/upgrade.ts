/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface CameraStreamOwner {
  readonly lifecycleVersion?: number;
  readonly stopping?: boolean;
  close(): Promise<void>;
}

/** Plain retained data lets freshly loaded code manage an owner across hot remounts. */
export interface CameraStreamUpgrade<T extends CameraStreamOwner> {
  previous?: T;
  replacement?: Promise<T>;
}

export function upgradeCameraStreams<T extends CameraStreamOwner>(
  previous: T,
  version: number,
  create: () => T,
  state: CameraStreamUpgrade<T>,
): Promise<T> {
  if (previous.lifecycleVersion === version && !previous.stopping) return Promise.resolve(previous);
  if (
    !Number.isSafeInteger(previous.lifecycleVersion) ||
    (previous.lifecycleVersion ?? 0) < 1 ||
    (previous.lifecycleVersion ?? Infinity) > version
  ) {
    // Legacy close() did not track recordings or confirm failed lease releases.
    return Promise.reject(
      new Error(
        'Restart Haus to load the updated camera engine. The previous session has been kept.',
      ),
    );
  }
  if (state.previous === previous && state.replacement) return state.replacement;
  state.previous = previous;
  const replacement = (async () => {
    await previous.close();
    return create();
  })().catch((error: unknown) => {
    // A verified owner retains its failed releases and can retry with the same identity.
    if (state.replacement === replacement) state.replacement = undefined;
    throw error;
  });
  state.replacement = replacement;
  return replacement;
}

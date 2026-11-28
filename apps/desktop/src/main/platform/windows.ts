/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
interface OwnerWindow {
  on(event: 'focus' | 'blur', listener: () => void): unknown;
  once(event: 'closed', listener: () => void): unknown;
}
interface WindowSource {
  on(
    event: 'browser-window-created',
    listener: (event: unknown, window: OwnerWindow) => void,
  ): unknown;
}

/** IPC is installed before the first window and outlives macOS window recreation. */
export function watchMainWindow(
  source: WindowSource,
  current: () => OwnerWindow | null,
  hooks: { focus(): void; blur(): void; closed(): void },
) {
  const attached = new WeakSet<OwnerWindow>();
  const bind = (candidate: OwnerWindow) => {
    if (attached.has(candidate)) return;
    attached.add(candidate);
    candidate.on('focus', () => {
      if (current() === candidate) hooks.focus();
    });
    candidate.on('blur', () => {
      if (current() === candidate) hooks.blur();
    });
    candidate.once('closed', () => {
      const owner = current();
      if (owner === candidate || owner === null) hooks.closed();
    });
  };
  const existing = current();
  if (existing) bind(existing);
  source.on('browser-window-created', (_event, candidate) => bind(candidate));
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect } from 'react';
import type { WorkspaceKeyEvent } from './workspace-types.js';

/** Feeds keys pressed outside the workspace, in the window or a native menu, to its shortcuts. */
export function useWorkspaceKeys(
  subscribe: ((listener: (event: WorkspaceKeyEvent) => void) => () => void) | undefined,
  handle: (
    key: string,
    mod: boolean,
    shift: boolean,
    alt: boolean,
    preventDefault: () => void,
  ) => void,
): void {
  useEffect(() => {
    if (!subscribe) return;
    return subscribe((event) => {
      handle(
        event.key ?? '',
        Boolean(event.modifiers?.cmd || event.modifiers?.ctrl || event.metaKey || event.ctrlKey),
        Boolean(event.modifiers?.shift || event.shiftKey),
        Boolean(event.modifiers?.alt || event.altKey),
        () => event.preventDefault(),
      );
    });
  });
}

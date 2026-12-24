/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect } from 'react';
import type { WorkspaceKeyEvent } from './workspace-types.js';

type HandleKey = (
  key: string,
  mod: boolean,
  shift: boolean,
  alt: boolean,
  preventDefault: () => void,
) => void;

interface PageKeyEvent {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  preventDefault(): void;
}

/** Feeds keys pressed inside the workspace to its shortcuts. */
export const pageKeys = (handle: HandleKey) => (event: PageKeyEvent) =>
  handle(
    event.key,
    Boolean(event.metaKey || event.ctrlKey),
    Boolean(event.shiftKey),
    Boolean(event.altKey),
    () => event.preventDefault(),
  );

/** Feeds keys pressed outside the workspace, in the window or a native menu, to its shortcuts. */
export function useWorkspaceKeys(
  subscribe: ((listener: (event: WorkspaceKeyEvent) => void) => () => void) | undefined,
  handle: HandleKey,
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

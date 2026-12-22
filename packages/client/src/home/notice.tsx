/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import { Text } from '@kgx/ui';

/** What is wrong with the page or the last action on it, under what the platform has to say. */
export function WorkspaceNotice({
  error,
  standing,
  children,
}: {
  readonly error: string | null;
  /** Why the hub may not have the latest of this page. */
  readonly standing: string | undefined;
  readonly children?: ReactNode;
}) {
  return (
    <>
      {children}
      {standing && (
        <Text tone="muted" role="status">
          {standing}
        </Text>
      )}
      {error && (
        <Text tone="critical" role="alert">
          {error}
        </Text>
      )}
    </>
  );
}

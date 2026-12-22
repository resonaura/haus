/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import {
  EmptyState as KgxEmptyState,
  EmptyStateContent,
  EmptyStateDescription,
  EmptyStateHeader,
  EmptyStateMedia,
  EmptyStateTitle,
} from '@kgx/ui';
import { UiIcon } from './icon.js';
import type { UiIconName } from './icons.js';

/** Says why there is nothing on a page and what would fill it. */
export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  readonly icon: UiIconName;
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <KgxEmptyState>
      <EmptyStateHeader>
        <EmptyStateMedia>
          <UiIcon name={icon} size={22} />
        </EmptyStateMedia>
        <EmptyStateTitle>{title}</EmptyStateTitle>
        <EmptyStateDescription>{description}</EmptyStateDescription>
      </EmptyStateHeader>
      {action && <EmptyStateContent>{action}</EmptyStateContent>}
    </KgxEmptyState>
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HostSelectProps } from '../../../renderers/host.js';
import { useHausUi } from '../../context.js';

/** Invisible platform form bridge; the visible picker always belongs to kit Select. */
export function SelectFormInput(props: HostSelectProps) {
  const ctx = useHausUi();
  const hidden = { ...props, ariaHidden: true, tabIndex: -1 };
  return ctx.contentHost.renderSelect?.(hidden, ctx) ?? ctx.host.renderSelect(hidden, ctx);
}

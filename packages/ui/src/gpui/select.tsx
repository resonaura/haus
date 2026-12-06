/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { createElement } from 'react';
import type { HostSelectProps } from '../renderers/host.js';
import { SelectInput } from '../primitives/kit/picker/legacy.js';

/** Native rendering shares the kit picker; HTML-only form leaves occupy no native space. */
export function GpuiSelect({ props }: { readonly props: HostSelectProps }) {
  if (props.ariaHidden || props.tabIndex === -1 || props.style?.pointerEvents === 'none')
    return null;
  return createElement(SelectInput, props);
}

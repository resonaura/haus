/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { VectorGraphic } from '../../primitives/media.js';
import { iconSource, renderIconNodes, UI_ICONS, type UiIconName } from '../icons.js';
import { useLucideCatalog } from './lucide.js';

function isCurated(name: string): name is UiIconName {
  return Object.hasOwn(UI_ICONS, name);
}

/**
 * Renders any Lucide icon by kebab-case name. The curated app catalog resolves synchronously;
 * other names resolve once the full set has loaded (nothing is drawn until then).
 */
export function RemoteGlyph({
  name,
  size = 22,
  color = 'currentColor',
  strokeWidth = 2,
}: {
  readonly name: string;
  readonly size?: number;
  readonly color?: string;
  readonly strokeWidth?: number;
}) {
  const curated = isCurated(name);
  const catalog = useLucideCatalog(!curated);
  const nodes = curated ? undefined : catalog?.get(name);
  if (!curated && !nodes)
    return <VectorGraphic viewWidth={24} viewHeight={24} width={size} height={size} />;
  const markup = curated
    ? iconSource(name, size, 'none', strokeWidth)
    : renderIconNodes(nodes ?? [], size, 'none', strokeWidth);
  return (
    <VectorGraphic
      viewWidth={24}
      viewHeight={24}
      width={size}
      height={size}
      stroke={color}
      rawSvgMarkup={markup}
      ariaHidden
    />
  );
}

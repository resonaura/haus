/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { corners, px, rgba } from '../ir/geometry.js';
import { SolidMaterial } from '../ir/materials.js';
import { Box, VectorGraphic } from './elements.js';

export interface QrGraphicData {
  readonly size: number;
  readonly path: string;
}

/** QR modules keep their polarity and quiet zone regardless of inherited theme/icon tint. */
export function QrGraphic({
  data,
  sizePx = 148,
  id,
  ariaLabel,
}: {
  readonly data: QrGraphicData;
  readonly sizePx?: number;
  readonly id?: string;
  readonly ariaLabel: string;
}) {
  return (
    <Box
      style={{
        layout: { width: px(sizePx), height: px(sizePx), overflow: 'hidden' },
        corners: corners(10),
        material: new SolidMaterial(rgba(255, 255, 255, 1)),
      }}
    >
      <VectorGraphic
        id={id}
        preserveColors
        shapeRendering="crispEdges"
        viewWidth={data.size}
        viewHeight={data.size}
        background="white"
        paths={[{ d: data.path, fill: 'black' }]}
        role="img"
        ariaLabel={ariaLabel}
        style={{ layout: { width: px(sizePx), height: px(sizePx) } }}
      />
    </Box>
  );
}

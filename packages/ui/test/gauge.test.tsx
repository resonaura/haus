/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** The usage gauge of a server and of its services. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { KgxUiProvider } from '@kgx/ui';
import { duoUsageArc, ServerUsageGauge } from '../src/components/servers/server-visuals.js';

const draw = (size: number, cpuPercent = 2) =>
  renderToStaticMarkup(
    <KgxUiProvider mode="dark">
      <ServerUsageGauge
        cpuPercent={cpuPercent}
        memoryBytes={0}
        totalMemoryBytes={1024}
        size={size}
      />
    </KgxUiProvider>,
  );

describe('the usage gauge', () => {
  it.each([40, 46])('has its number in the middle of the ring at %i pixels', (size) => {
    const html = draw(size);
    const text = /<text x="([\d.]+)" y="([\d.]+)" font-size="([\d.]+)"[^>]*>(\d+)%</.exec(html);
    const [x = 0, y = 0, fontSize = 0] = (text ?? []).slice(1, 4).map(Number);
    expect(x).toBe(16);
    // A digit is 0.71 of its font high, and the ring is drawn around 15.2.
    expect(y - (fontSize * 0.71) / 2).toBeCloseTo(15.2, 5);
    expect(html).toContain('text-anchor="middle"');
  });

  it('has dots without an outline, which would make them bigger', () => {
    const dots = draw(40).match(/<circle[^>]*>/g) ?? [];
    expect(dots).toHaveLength(4);
    for (const dot of dots) expect(dot).toContain('stroke="none"');
  });

  it('draws a short arc with a few points, so that its end stays round', () => {
    expect(duoUsageArc(0.01).match(/L/g)).toHaveLength(1);
    expect(duoUsageArc(1).match(/L/g)).toHaveLength(72);
  });
});

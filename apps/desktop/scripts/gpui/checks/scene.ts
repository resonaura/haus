/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** What checks of incremental drawing share. */
import { createTestRoot } from '@kgx/react/testing';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';

/** The demo home without lights that change by themselves. */
export function makeStaticSnapshot() {
  const snap = createDemoSnapshot();
  return {
    ...snap,
    states: snap.states.map((entity) => {
      if (!entity.attributes || !('effect' in entity.attributes)) return entity;
      const nextAttrs = { ...entity.attributes };
      delete nextAttrs.effect;
      return { ...entity, attributes: nextAttrs };
    }),
  };
}

/** Runs with a window of its own, and closes it with the drawing of every other check. */
export function withRoot(
  size: { width: number; height: number },
  fn: (ctx: ReturnType<typeof createTestRoot>) => void | Promise<void>,
): Promise<void> {
  const root = createTestRoot(size);
  return Promise.resolve(fn(root)).finally(() => {
    root.renderer.setIncrementalRendering(null);
    root.unmount();
  });
}

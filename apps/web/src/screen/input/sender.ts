/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ScreenKey } from './keys.js';

type Source = 'keys' | 'pad';

/**
 * Presses keys on the page as a keyboard does. An Xbox can tell of one press twice, as a key and
 * as a button of the controller, and then the first of them counts.
 */
export class KeySender {
  private readonly held = new Map<ScreenKey, Source>();

  /** Back was pressed, and nothing on the page wanted it. */
  onLeave: (() => void) | undefined;

  constructor(private readonly page: Document = document) {}

  /** Whether this source may press the key now. */
  private take(key: ScreenKey, source: Source): boolean {
    const holder = this.held.get(key);
    if (holder && holder !== source) return false;
    this.held.set(key, source);
    return true;
  }

  /** A real key goes its own way. Says whether it may. */
  passes(key: ScreenKey, down: boolean): boolean {
    if (down) return this.take(key, 'keys');
    if (this.held.get(key) !== 'keys') return false;
    this.held.delete(key);
    return true;
  }

  down(key: ScreenKey, source: Source, repeat = false): void {
    if (!this.take(key, source)) return;
    const target = this.target();
    const wanted = !this.dispatch(target, 'keydown', key, repeat);
    if (key === 'Escape') {
      if (!wanted && !repeat) this.onLeave?.();
    } else if (key === 'Enter' && !wanted && target instanceof HTMLElement) {
      // Made keys press no buttons, so this does what the browser does for real ones.
      target.click();
    }
  }

  up(key: ScreenKey, source: Source): void {
    if (this.held.get(key) !== source) return;
    this.held.delete(key);
    this.dispatch(this.target(), 'keyup', key, false);
  }

  /** The screen went away in the middle of a press. */
  release(): void {
    this.held.clear();
  }

  private target(): Element {
    return this.page.activeElement ?? this.page.body;
  }

  private dispatch(target: Element, type: string, key: ScreenKey, repeat: boolean): boolean {
    return target.dispatchEvent(
      new KeyboardEvent(type, { key, code: key, repeat, bubbles: true, cancelable: true }),
    );
  }
}

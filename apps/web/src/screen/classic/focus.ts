/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * The focus of the classic page. It is a class and not the focus of the browser, because these
 * browsers draw their own frame and some of them walk links by themselves.
 */
export type Way = 'up' | 'down' | 'left' | 'right';

export interface Stop {
  readonly id: string;
  readonly press: () => void;
}

const HERE = ' here';
let stops: Readonly<Record<string, Stop>> = {};
let order: readonly Stop[] = [];
let here = '';

const strip = (node: HTMLElement) => {
  node.className = node.className.replace(HERE, '');
};

/** Brings what has the focus into sight. NetCast scrolls no pages, so the page itself moves. */
function reveal(node: HTMLElement): void {
  const page = document.getElementById('page');
  const window_ = document.getElementById('window');
  if (!page || !window_) return;
  let inside = false;
  for (let up: Node | null = node; up; up = up.parentNode) if (up === page) inside = true;
  if (!inside) return;
  const top = node.getBoundingClientRect().top - page.getBoundingClientRect().top;
  const height = window_.clientHeight;
  const now = -(parseFloat(page.style.top) || 0);
  // The first row brings its title along.
  let next = now;
  if (top < now + height * 0.15) next = Math.max(0, top - height * 0.15);
  if (top + node.offsetHeight > now + height) next = top + node.offsetHeight - height + 4;
  page.style.top = `${-Math.round(next)}px`;
}

export function goTo(id: string): void {
  const before = document.getElementById(here);
  if (before) strip(before);
  const node = document.getElementById(id);
  if (!node) return;
  here = id;
  strip(node);
  node.className += HERE;
  reveal(node);
}

/** After the page was drawn again. The focus stays, or goes to the first that wants it. */
export function setStops(next: readonly Stop[], wanted: string): void {
  const all: Record<string, Stop> = {};
  for (let index = 0; index < next.length; index++) {
    const stop = next[index];
    if (stop) all[stop.id] = stop;
  }
  stops = all;
  order = next;
  const first = order[0];
  goTo(all[wanted] ? wanted : all[here] ? here : first ? first.id : '');
}

export const focused = (): string => here;

export function press(id = here): void {
  const stop = stops[id];
  if (stop) stop.press();
}

/** The nearest one that way. Straight ahead counts more than near. */
export function move(way: Way): void {
  const node = document.getElementById(here);
  if (!node) return;
  const from = node.getBoundingClientRect();
  const flat = way === 'left' || way === 'right';
  const sign = way === 'right' || way === 'down' ? 1 : -1;
  let best = '';
  let least = Infinity;
  for (let index = 0; index < order.length; index++) {
    const stop = order[index];
    const other = stop && stop.id !== here ? document.getElementById(stop.id) : null;
    if (!stop || !other) continue;
    const to = other.getBoundingClientRect();
    const start = flat ? from.left : from.top;
    const ahead = ((flat ? to.left : to.top) - start) * sign;
    const nearEdge = flat
      ? sign > 0
        ? to.left - from.right
        : from.left - to.right
      : sign > 0
        ? to.top - from.bottom
        : from.top - to.bottom;
    if (ahead <= 1 || nearEdge < -2) continue;
    // How far it is to the side, and nothing while the two overlap.
    const aside = flat
      ? Math.max(0, to.top - from.bottom, from.top - to.bottom)
      : Math.max(0, to.left - from.right, from.left - to.right);
    if (flat && aside > 0) continue;
    const lean = Math.abs(flat ? to.top - from.top : to.left - from.left) / 100;
    const far = nearEdge + aside * 2 + lean;
    if (far < least) {
      least = far;
      best = stop.id;
    }
  }
  if (best) goTo(best);
}

/** The pointer that some of these browsers move with the arrows, or with a remote in the air. */
export function followPointer(): void {
  const under = (event: Event): string => {
    let node = event.target as Node | null;
    for (; node; node = node.parentNode) {
      const id = (node as Partial<HTMLElement>).id;
      if (id && stops[id]) return id;
    }
    return '';
  };
  document.onmouseover = (event) => {
    const id = under(event);
    if (id && id !== here) goTo(id);
  };
  document.onclick = (event) => {
    const id = under(event);
    if (!id) return;
    goTo(id);
    press(id);
  };
}

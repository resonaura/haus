/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { Named, Thing } from './home.js';
import type { Stop } from './focus.js';

/** A page as text, and what can be pressed on it. */
export interface Sheet {
  html: string;
  readonly stops: Stop[];
}

const SIGNS: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
/** Names come from people and devices, and must never become a part of the page. */
export const safe = (text: string): string => text.replace(/[&<>"']/g, (sign) => SIGNS[sign] || '');

export const heading = (text: string) => `<h1>${safe(text)}</h1>`;
export const words = (text: string, kind = '') => `<p class="${kind}">${safe(text)}</p>`;
export const row = (html: string) => `<div class="row">${html}</div>`;

export function button(sheet: Sheet, id: string, label: string, press: () => void, kind = '') {
  sheet.stops.push({ id, press });
  return `<div class="stop ${kind}" id="${safe(id)}"><div class="face">${safe(label)}</div></div>`;
}

function tile(id: string, title: string, detail: string, kind: string): string {
  return `<div class="stop tile ${kind}" id="${safe(id)}"><div class="face"><i></i><b>${safe(title)}</b><span>${safe(detail)}</span></div></div>`;
}

export function thingTile(sheet: Sheet, item: Thing, room: string, press: () => void): string {
  sheet.stops.push({ id: `thing-${item.id}`, press });
  const kind = item.reachable ? (item.on ? 'on' : '') : 'gone';
  return tile(`thing-${item.id}`, item.name, room ? `${item.state} · ${room}` : item.state, kind);
}

export function namedTile(
  sheet: Sheet,
  id: string,
  item: Named,
  detail: string,
  press: () => void,
): string {
  sheet.stops.push({ id, press });
  return tile(id, item.name, detail, 'flat');
}

/** A bar that shows a level. The number is beside it, so it is not told by the bar alone. */
export const bar = (name: string, value: number | undefined) =>
  `<div class="level"><span>${safe(name)}</span><b>${value === undefined ? '–' : `${value}%`}</b><div class="bar"><div style="width:${value || 0}%"></div></div></div>`;

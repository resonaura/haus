/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** Recognize the actuator collection and its fixed output report, never a byte-pattern substring. */
export function appleActuatorDescriptor(bytes: Uint8Array): boolean {
  if (!bytes.length || bytes.length > 4096) return false;
  let page = 0,
    usage = 0,
    id = 0,
    size = 0,
    count = 0,
    bits = 0;
  const collections: boolean[] = [];
  const globals: { page: number; id: number; size: number; count: number }[] = [];
  for (let at = 0; at < bytes.length;) {
    const prefix = bytes[at++];
    if (prefix === 0xfe) return false;
    const length = (prefix & 3) === 3 ? 4 : prefix & 3;
    if (at + length > bytes.length) return false;
    let value = 0;
    for (let i = 0; i < length; i++) value += bytes[at++] * 2 ** (i * 8);
    const type = (prefix >> 2) & 3,
      tag = prefix >> 4;
    if (type === 1) {
      if (tag === 0) page = value;
      else if (tag === 7) size = value;
      else if (tag === 8) id = value;
      else if (tag === 9) count = value;
      else if (tag === 10) {
        if (globals.length >= 16) return false;
        globals.push({ page, id, size, count });
      } else if (tag === 11) {
        const previous = globals.pop();
        if (!previous) return false;
        ({ page, id, size, count } = previous);
      }
    } else if (type === 2 && tag === 0) usage = value;
    else if (type === 0) {
      if (tag === 10) {
        if (collections.length >= 16) return false;
        collections.push(
          collections.includes(true) || (value === 1 && page === 0xff00 && usage === 0x0d),
        );
      } else if (tag === 12) {
        if (!collections.length) return false;
        collections.pop();
      } else if (tag === 9 && id === 0x53) {
        if (!collections.includes(true) || size > 32 || count > 104) return false;
        bits += size * count;
      }
      usage = 0;
    }
  }
  return !collections.length && !globals.length && bits === 104;
}

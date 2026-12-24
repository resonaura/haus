/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** The rings of the focus are shadows without blur, and stay. */
export const hardShadows = (value: string): string =>
  value
    .split(/,(?![^(]*\))/)
    .filter((shadow) => {
      const [, , blur = '0'] =
        shadow.replace(/\([^)]*\)/g, '').match(/-?\d[\d.]*(px)?(?=\s|$)/g) ?? [];
      return parseFloat(blur) === 0;
    })
    .join(',') || 'none';

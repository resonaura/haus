/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** The words of flexible boxes in a sheet, as Chromium before 29 and Safari before 9 know them. */
export const olderWords = (sheet: string): string =>
  sheet
    .replace(/([;{\s]display\s*:\s*)(inline-)?flex\b/g, '$1-webkit-$2flex')
    .replace(
      /([;{\s])(flex(?:-\w+)?|align-(?:items|self|content)|justify-content|order)(\s*:)/g,
      '$1-webkit-$2$3',
    );

/** Before Chromium 49 and Safari 9.1 a style with `var()` is dropped, and not even its spare value is read. */
export const spareValues = (sheet: string): string =>
  sheet.replace(/var\(\s*--[\w-]+\s*,\s*((?:[^()]|\([^()]*\))*)\)/g, '$1');

/** The parts of the app bring sheets of their own while it runs, so all that come are read. */
export function followSheets(page: Document, older: (sheet: string) => string): void {
  const read = (node: Node | null) => {
    if (!(node instanceof HTMLStyleElement)) return;
    const next = older(node.textContent ?? '');
    if (next !== node.textContent) node.textContent = next;
  };
  for (const sheet of Array.from(page.querySelectorAll('style'))) read(sheet);
  new MutationObserver((changes) => {
    for (const { target, addedNodes } of changes) {
      read(target);
      read(target.parentNode);
      Array.from(addedNodes).forEach(read);
    }
  }).observe(page, { subtree: true, childList: true, characterData: true });
}

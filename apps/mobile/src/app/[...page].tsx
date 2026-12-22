/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Redirect, useGlobalSearchParams, usePathname } from 'expo-router';

/** `haus://room/kitchen` and other addresses of a page. The home decides whether there is one. */
export default function Page() {
  const path = usePathname();
  // A TV or a watch adds which device it is about. What that means, the home decides as well.
  const query = Object.entries(useGlobalSearchParams())
    .filter(([name, value]) => name !== 'page' && typeof value === 'string')
    .map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`)
    .join('&');
  return <Redirect href={{ pathname: '/', params: { view: query ? `${path}?${query}` : path } }} />;
}

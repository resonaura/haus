/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect } from 'react';
import { useGlobalSearchParams, usePathname, useRouter } from 'expo-router';

/** `haus://room/kitchen` and other addresses of a page. The home decides whether there is one. */
export default function Page() {
  const router = useRouter();
  const path = usePathname();
  // A TV or a watch adds which device it is about. What that means, the home decides as well.
  const query = Object.entries(useGlobalSearchParams())
    .filter(([name, value]) => name !== 'page' && typeof value === 'string')
    .map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`)
    .join('&');
  const view = query ? `${path}?${query}` : path;
  // Back to the home that is open. A redirect would put a second one on top, without what the
  // first one shows, such as the demo.
  useEffect(() => router.dismissTo({ pathname: '/', params: { view } }), [router, view]);
  return null;
}

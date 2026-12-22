/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Redirect, usePathname } from 'expo-router';

/** `haus://room/kitchen` and other addresses of a page. The home decides whether there is one. */
export default function Page() {
  return <Redirect href={{ pathname: '/', params: { view: usePathname() } }} />;
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { HomeRoute } from '@haus/ui/components';
import { MobileApp } from '../home/app';
import { holdRuntime } from '../home/alive';
import { followNotes } from '../platform/surface/taps';

/** The home. `?view=/room/kitchen` opens a page of it. */
export default function Home() {
  const router = useRouter();
  const { view } = useLocalSearchParams<{ view?: string }>();
  const [{ runtime, release }] = useState(() => holdRuntime());
  useEffect(() => release, [release]);
  useEffect(() => followNotes((link) => router.setParams({ view: link })), [router]);
  // The page someone went to by hand replaces the one a link asked for, so the same link works again.
  const onRouteChange = useCallback(
    (_route: HomeRoute) => {
      if (view) router.setParams({ view: undefined });
    },
    [router, view],
  );
  const onLinkDone = useCallback(() => router.setParams({ view: undefined }), [router]);
  return (
    <MobileApp
      runtime={runtime}
      link={view}
      onRouteChange={onRouteChange}
      onLinkDone={onLinkDone}
    />
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { HomeRoute } from '@haus/ui/components';
import { MobileApp } from '../home/app';
import { MobileRuntime } from '../home/runtime';
import { createNativePlatform } from '../platform/native';

/** The home. `?view=/room/kitchen` opens a page of it. */
export default function Home() {
  const router = useRouter();
  const { view } = useLocalSearchParams<{ view?: string }>();
  const [runtime] = useState(() => new MobileRuntime(createNativePlatform()));
  useEffect(() => () => runtime.dispose(), [runtime]);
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

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import type { Preferences } from '@haus/core/preferences';
import type { UniversalMediaProjection } from '@haus/ha/media';
import type { HausAction, Snapshot } from '@haus/ha/types';
import type {
  HomeKitBridgeQrSvg,
  SystemDriverUiStatus,
  UniversalMediaWorkspaceProps,
} from '@haus/ui/components';

export interface UniversalMediaRuntime {
  readonly snapshot: Pick<Snapshot, 'states' | 'areas' | 'devices' | 'entities' | 'config'>;
  readonly preferences: Pick<
    Preferences,
    'mediaGroups' | 'mediaReceivers' | 'mediaDeviceProfiles' | 'cameraTalkbackTargets' | 'hiddenApp'
  >;
  readonly hubId?: string;
  readonly hubName?: string;
  readonly call: (action: HausAction) => Promise<unknown>;
  readonly savePreferences: (patch: Partial<Preferences>) => void;
  readonly requestHub?: (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Record<string, unknown>,
  ) => Promise<unknown>;
  readonly checkMicrophonePermission?: () => Promise<boolean>;
  readonly requestMicrophonePermission?: () => Promise<boolean>;
  readonly encodeQr?: (payload: string | undefined) => HomeKitBridgeQrSvg | undefined;
  readonly systemDriverStatus?: SystemDriverUiStatus;
  readonly firstTimeHausAudioPrompt?: boolean;
  readonly onInstallSystemDriver?: () => Promise<void>;
  readonly onSelectSystemAudioAsDefault?: () => Promise<void>;
  readonly restorePreviousOsOutput?: () => Promise<void>;
  readonly onActiveRouteChange?: (routeId: string | undefined) => void;
  readonly onError?: (error: unknown) => void;
}

export interface UniversalMediaControllerResult {
  readonly projection: UniversalMediaProjection;
  readonly workspaceProps: UniversalMediaWorkspaceProps;
}

export function useMicrophonePermission(check: UniversalMediaRuntime['checkMicrophonePermission']) {
  const [permission, setPermission] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (check) {
      void check()
        .then((granted) => {
          if (!cancelled) setPermission(granted);
        })
        .catch(() => {
          if (!cancelled) setPermission(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [check]);

  return [permission, setPermission] as const;
}

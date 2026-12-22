/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { DiscoveredHomeTargetType } from '@haus/core/pairing';
import type { ReactNode } from 'react';
import type { UiStyleSpec } from '@kgx/ir';
import type { DesktopWindowControlsMode, SafeAreaInsets } from '@kgx/ui';
import type { ProvisionWifi } from './network.js';

export type OnboardingConnectionMode = 'haus-hub' | 'home-assistant';

export interface DiscoveredHomeServer {
  readonly requiresPin?: boolean;
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly kind?: string;
  readonly targetType?: DiscoveredHomeTargetType;
  readonly homeId?: string;
  readonly hubId?: string;
  readonly hubCount?: number;
  readonly onboarded?: boolean;
  readonly memberUrls?: readonly string[];
  readonly memberNames?: readonly string[];
}

export interface OnboardingSessionSummary {
  readonly name?: string;
  readonly url: string;
  readonly kind?: OnboardingConnectionMode;
}

export interface ConnectHomePanelProps {
  readonly localLights?: import('@haus/core/device').LocalPort;
  readonly servers: readonly DiscoveredHomeServer[];
  readonly scanning: boolean;
  readonly pending: boolean;
  readonly explicitHa: boolean;
  readonly url: string;
  readonly code: string;
  readonly pairingUrl: string | null;
  readonly pairingTargetName?: string | null;
  readonly currentSession?: OnboardingSessionSummary | null;
  readonly error?: string | null;
  readonly notice?: string | null;
  readonly showHeader?: boolean;
  readonly title?: string;
  readonly subtitle?: string;
  readonly fieldStyle?: UiStyleSpec;
  readonly onUrlChange: (value: string) => void;
  readonly onCodeChange: (value: string) => void;
  readonly onSubmit: (address: string, selected?: DiscoveredHomeServer) => void;
  readonly onToggleExplicitHa?: (next: boolean) => void;
  readonly onScan?: () => void;
  readonly onCancelPairing?: () => void;
  readonly onClose?: () => void;
  readonly cancelLabel?: string;
}

export interface OnboardingShellProps {
  readonly maxWidthPx?: number;
  readonly contentKey?: string;
  readonly windowControls?: DesktopWindowControlsMode;
  readonly trafficLights?: boolean;
  readonly fullscreen?: boolean;
  readonly safeArea?: SafeAreaInsets;
  readonly topLeading?: ReactNode;
  readonly topTrailing?: ReactNode;
  readonly footerNote?: string;
  readonly children: ReactNode;
}

export interface HomeConnectionStatusScreenProps {
  readonly kind: 'opening' | 'connecting' | 'error';
  readonly session?: OnboardingSessionSummary | null;
  readonly busy?: boolean;
  readonly offline?: boolean;
  readonly error?: string | null;
  readonly title?: string;
  readonly subtitle?: string;
  readonly windowControls?: DesktopWindowControlsMode;
  readonly trafficLights?: boolean;
  readonly fullscreen?: boolean;
  readonly safeArea?: SafeAreaInsets;
  readonly primaryActionLabel?: string;
  readonly onPrimaryAction?: () => void;
  readonly onReconnect?: () => void;
  readonly onDisconnect?: () => void;
  readonly onManageConnection?: () => void;
  readonly onExploreDemo?: () => void;
  readonly exploreDemoLabel?: string;
}

export interface HomeOnboardingConnectRequest {
  readonly address: string;
  readonly code?: string;
  readonly explicitHa: boolean;
  readonly selected?: DiscoveredHomeServer;
}

export interface HomeOnboardingFlowProps {
  readonly localLights?: import('@haus/core/device').LocalPort;
  readonly mode: 'connect' | 'manage' | 'session-status' | 'opening' | 'error';
  readonly servers?: readonly DiscoveredHomeServer[];
  readonly scanning?: boolean;
  readonly busy?: boolean;
  readonly offline?: boolean;
  readonly pairingUrl?: string | null;
  readonly error?: string | null;
  readonly notice?: string | null;
  readonly session?: OnboardingSessionSummary | null;
  readonly autoScan?: boolean;
  readonly initialExplicitHa?: boolean;
  readonly windowControls?: DesktopWindowControlsMode;
  readonly trafficLights?: boolean;
  readonly fullscreen?: boolean;
  readonly safeArea?: SafeAreaInsets;
  readonly onConnect?: (request: HomeOnboardingConnectRequest) => void | Promise<void>;
  /** Gives a new hub Wi-Fi, on devices that can check its certificate. */
  readonly onProvision?: ProvisionWifi;
  readonly onScan?: (explicitHa: boolean) => void | Promise<void>;
  readonly onCancelPairing?: () => void;
  readonly onReconnect?: () => void;
  readonly onDisconnect?: () => void;
  readonly onManageConnection?: () => void;
  readonly onBack?: () => void;
  readonly backLabel?: string;
  readonly onExploreDemo?: () => void;
  readonly exploreDemoLabel?: string;
}

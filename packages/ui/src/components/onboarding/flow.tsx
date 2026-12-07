/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useRef, useState } from 'react';
import { HausButton } from '../../primitives/controls.js';
import { UiIcon } from '../icon.js';
import { ConnectHomePanel } from './connect-panel.js';
import { OnboardingShell } from './shell.js';
import { HomeConnectionStatusScreen } from './status-screen.js';
import type { DiscoveredHomeServer, HomeOnboardingFlowProps } from './types.js';

/**
 * Turnkey onboarding & Home connection screen owned by `@haus/ui`.
 * Manages connection mode (`Haus Hub` / `Home Assistant`), address/code inputs,
 * selected-target context, automatic discovery triggers, and traffic-light-safe framing
 * so GPUIX and other desktop hosts simply pass session/runtime bindings.
 */
export function HomeOnboardingFlow({
  mode,
  servers = [],
  scanning = false,
  busy = false,
  offline = false,
  pairingUrl = null,
  error = null,
  notice = null,
  session = null,
  autoScan = true,
  initialExplicitHa,
  trafficLights = false,
  fullscreen = false,
  onConnect,
  onScan,
  onCancelPairing,
  onReconnect,
  onDisconnect,
  onManageConnection,
  onBack,
  backLabel = 'Back to home',
  onExploreDemo,
  exploreDemoLabel = 'Explore demo home',
}: HomeOnboardingFlowProps) {
  const defaultExplicitHa =
    initialExplicitHa ?? Boolean(mode === 'manage' && session?.kind === 'home-assistant');
  const [explicitHa, setExplicitHa] = useState(defaultExplicitHa);
  const [address, setAddress] = useState(() => (mode === 'manage' ? (session?.url ?? '') : ''));
  const codeRef = useRef('');
  const [codeValue, setCodeValue] = useState('');
  const [selectedTarget, setSelectedTarget] = useState<DiscoveredHomeServer | null>(null);

  useEffect(() => {
    codeRef.current = '';
    setCodeValue('');
    if (!pairingUrl) setSelectedTarget(null);
  }, [pairingUrl]);

  useEffect(() => {
    if (mode !== 'connect' && mode !== 'manage') return;
    if (!autoScan || pairingUrl || !onScan) return;
    void onScan(explicitHa);
  }, [autoScan, explicitHa, mode, onScan, pairingUrl]);

  if (mode === 'opening' || mode === 'error' || mode === 'session-status') {
    return (
      <HomeConnectionStatusScreen
        kind={mode === 'session-status' ? 'connecting' : mode}
        session={session}
        busy={busy}
        offline={offline}
        error={error}
        trafficLights={trafficLights}
        fullscreen={fullscreen}
        primaryActionLabel={backLabel}
        onPrimaryAction={onBack}
        onReconnect={onReconnect}
        onDisconnect={onDisconnect}
        onManageConnection={onManageConnection}
        onExploreDemo={onExploreDemo}
        exploreDemoLabel={exploreDemoLabel}
      />
    );
  }

  const isManage = mode === 'manage';
  const effectiveUrl = address || (isManage && !explicitHa ? (session?.url ?? '') : '');

  const submit = (target?: string, selected?: DiscoveredHomeServer) => {
    const rawTarget = (target ?? pairingUrl ?? effectiveUrl).trim();
    const rawCode = codeRef.current.trim();
    if (busy || !(pairingUrl ? rawCode : rawTarget)) return;
    if (selected) setSelectedTarget(selected);
    void onConnect?.({
      address: rawTarget,
      code: pairingUrl ? rawCode : undefined,
      explicitHa,
      selected,
    });
    codeRef.current = '';
    setCodeValue('');
  };

  const topLeading =
    isManage && onBack ? (
      <HausButton
        id="hub-close"
        variant="plain"
        size="sm"
        icon={<UiIcon name="arrow-left" size={14} />}
        disabled={busy}
        onPress={onBack}
      >
        {backLabel}
      </HausButton>
    ) : undefined;

  const topTrailing =
    !isManage && onExploreDemo ? (
      <HausButton
        id="hub-close"
        variant="plain"
        size="sm"
        disabled={busy}
        onPress={onExploreDemo}
      >
        {exploreDemoLabel}
      </HausButton>
    ) : undefined;

  return (
    <OnboardingShell
      maxWidthPx={556}
      trafficLights={trafficLights}
      fullscreen={fullscreen}
      topLeading={topLeading}
      topTrailing={topTrailing}
      footerNote={
        explicitHa
          ? 'Home Assistant credentials stay private on this device.'
          : 'Your Home stays local and private. Pairing uses verified encrypted credentials.'
      }
    >
      <ConnectHomePanel
        servers={servers}
        scanning={scanning}
        pending={busy}
        explicitHa={explicitHa}
        url={address}
        code={codeValue}
        pairingUrl={pairingUrl}
        pairingTargetName={selectedTarget?.name}
        currentSession={isManage ? session : null}
        title={
          pairingUrl
            ? 'Confirm pairing code'
            : isManage
              ? 'Manage home connection'
              : explicitHa
                ? 'Connect Home Assistant'
                : 'Welcome to Haus'
        }
        subtitle={
          pairingUrl
            ? 'Enter the one-time code displayed on an already-connected device in your Home.'
            : isManage
              ? 'Switch to another Home on your network, or enter a Hub address below.'
              : explicitHa
                ? 'Connect directly to Home Assistant and sign in securely in your browser.'
                : 'Pick your Home or a new Haus Hub on your local network to get started.'
        }
        error={error}
        notice={notice}
        onUrlChange={setAddress}
        onCodeChange={(value) => {
          codeRef.current = value;
          setCodeValue(value);
        }}
        onSubmit={(target, selected) => submit(target, selected)}
        onToggleExplicitHa={(next) => {
          setExplicitHa(next);
          setAddress('');
          setSelectedTarget(null);
          onCancelPairing?.();
        }}
        onScan={onScan ? () => void onScan(explicitHa) : undefined}
        onCancelPairing={() => {
          setSelectedTarget(null);
          onCancelPairing?.();
        }}
      />
    </OnboardingShell>
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { HausButton } from '../../primitives/controls.js';
import { Box, Divider, Row, Stack, Text } from '../../primitives/elements.js';
import { SegmentedControl } from '../../primitives/kit/segmented.js';
import { HausSpinner } from '../../primitives/spinner.js';
import { ManagementStatusPill } from '../brand/glass-controls.js';
import { UiIcon } from '../icon.js';
import { DiscoveredHomeCard, DiscoveryEmptyCard } from './discovery.js';
import {
  formatHostLabel,
  OnboardingActiveSessionBanner,
  OnboardingAlert,
  OnboardingBrandHero,
  OnboardingField,
} from './parts.js';
import type { ConnectHomePanelProps, OnboardingConnectionMode } from './types.js';

function SectionDivider({ label }: { readonly label: string }) {
  return (
    <Row align="center" gapPx={10} style={{ layout: { width: pct(100), padding: insets(2, 0) } }}>
      <Box style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
        <Divider />
      </Box>
      <Text
        size={10}
        weight={600}
        tone="muted"
        style={{ typography: { size: 10, weight: 600, letterSpacing: 0.1, uppercase: true } }}
      >
        {label}
      </Text>
      <Box style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
        <Divider />
      </Box>
    </Row>
  );
}

/**
 * Shared Home & Hub connection workflow used across Desktop GPUIX, Electron ConnectDialog,
 * and Mobile Expo. Supports automatic local discovery, manual address entry, Home Assistant
 * explicit sign-in, and guided 2-step encrypted pairing.
 */
export function ConnectHomePanel({
  servers,
  scanning,
  pending,
  explicitHa,
  url,
  code,
  pairingUrl,
  pairingTargetName,
  currentSession,
  error,
  notice,
  showHeader = true,
  title,
  subtitle,
  fieldStyle,
  onUrlChange,
  onCodeChange,
  onSubmit,
  onToggleExplicitHa,
  onScan,
  onCancelPairing,
  onClose,
  cancelLabel = 'Keep exploring for now',
}: ConnectHomePanelProps) {
  const submitDisabled = pending || (pairingUrl ? !code.trim() : !url.trim());
  const primaryHomes = explicitHa
    ? servers
    : servers.filter((server) => server.targetType !== 'standalone-hub');
  const standaloneHubs = explicitHa
    ? []
    : servers.filter((server) => server.targetType === 'standalone-hub');
  const currentNormalizedUrl = currentSession?.url.replace(/\/+$/, '');
  const isCurrentServer = (serverUrl: string) =>
    Boolean(currentNormalizedUrl && serverUrl.replace(/\/+$/, '') === currentNormalizedUrl);
  const hasDiscovered = primaryHomes.length > 0 || standaloneHubs.length > 0;
  const matchedPairingServer = pairingUrl
    ? servers.find((server) => server.url.replace(/\/+$/, '') === pairingUrl.replace(/\/+$/, ''))
    : undefined;
  const resolvedPairingName =
    pairingTargetName ??
    matchedPairingServer?.name ??
    (pairingUrl ? formatHostLabel(pairingUrl) : '');

  if (pairingUrl) {
    return (
      <Stack gapPx={18} style={{ layout: { width: pct(100), maxWidth: px(500) } }}>
        {showHeader && (
          <OnboardingBrandHero
            icon="key-round"
            title={title ?? 'Confirm pairing code'}
            subtitle={
              subtitle ?? 'Verify this device with the one-time code shown on your connected Home.'
            }
            step={{ current: 2, total: 2, label: 'Device verification' }}
          />
        )}

        <Row
          id="pairing-target-summary"
          align="center"
          justify="between"
          gapPx={12}
          style={{
            layout: {
              width: pct(100),
              padding: insets(12, 14),
            },
            material: new SolidMaterial(colorToken('surface')),
            border: { width: 1, color: colorToken('border') },
            corners: corners(16),
          }}
        >
          <Row align="center" gapPx={10} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Box
              style={{
                layout: {
                  width: px(36),
                  height: px(36),
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                },
                material: new SolidMaterial(colorToken('surfaceSecondary')),
                corners: corners(11),
              }}
            >
              <UiIcon name="shield-check" size={18} />
            </Box>
            <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
              <Text
                size={13.5}
                weight={600}
                style={{ typography: { maxLines: 1, truncate: true } }}
              >
                {resolvedPairingName}
              </Text>
              <Text
                size={11.5}
                tone="muted"
                mono
                style={{ typography: { maxLines: 1, truncate: true } }}
              >
                {formatHostLabel(pairingUrl)}
              </Text>
            </Stack>
          </Row>
          <ManagementStatusPill label="Encrypted" tone="success" showDot />
        </Row>

        <OnboardingField
          id="hub-code"
          label="Pairing code"
          icon="key-round"
          mono
          value={code}
          placeholder="XXXX - XXXX"
          hint="Open Haus on an already-connected device in your Home and enter the 8-character code shown there. Spaces and dashes are optional."
          maxLength={32}
          disabled={pending}
          autoFocus
          customStyle={fieldStyle}
          onChange={onCodeChange}
          onSubmit={() => {
            if (!submitDisabled) onSubmit(pairingUrl);
          }}
        />

        {error && <OnboardingAlert tone="critical" message={error} />}

        <Row gapPx={10} align="center" style={{ layout: { width: pct(100) } }}>
          {onCancelPairing && (
            <HausButton
              id="hub-cancel-pairing"
              variant="plain"
              icon={<UiIcon name="arrow-left" size={15} />}
              disabled={pending}
              onPress={onCancelPairing}
            >
              Back
            </HausButton>
          )}
          <Box style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <HausButton
              id="hub-connect"
              variant="filled"
              fullWidth
              loading={pending}
              disabled={submitDisabled}
              onPress={() => onSubmit(pairingUrl)}
            >
              {pending ? 'Pairing…' : 'Pair with this Home'}
              <UiIcon name="arrow-right" size={15} />
            </HausButton>
          </Box>
        </Row>

        {onClose && (
          <Row justify="center" style={{ layout: { width: pct(100) } }}>
            <HausButton
              id="hub-close"
              variant="plain"
              size="sm"
              disabled={pending}
              onPress={onClose}
            >
              {cancelLabel}
            </HausButton>
          </Row>
        )}
      </Stack>
    );
  }

  const activeMode: OnboardingConnectionMode = explicitHa ? 'home-assistant' : 'haus-hub';

  return (
    <Stack gapPx={14} style={{ layout: { width: pct(100), maxWidth: px(500) } }}>
      {showHeader && (
        <OnboardingBrandHero
          icon={explicitHa ? 'wifi' : 'house'}
          title={title ?? (explicitHa ? 'Connect Home Assistant' : 'Bring your home closer')}
          subtitle={
            subtitle ??
            (explicitHa
              ? 'Connect directly to Home Assistant and sign in securely in your browser.'
              : 'Choose a Home on your network, set up a new Haus Hub, or enter an address.')
          }
        />
      )}

      {currentSession && <OnboardingActiveSessionBanner session={currentSession} />}

      {onToggleExplicitHa && (
        <Box style={{ layout: { width: pct(100) } }}>
          <SegmentedControl<OnboardingConnectionMode>
            id="hub-target-mode"
            size="md"
            aria-label="Connection type"
            value={activeMode}
            style={{ layout: { width: pct(100) } }}
            items={[
              {
                value: 'haus-hub',
                testId: 'hub-mode-haus',
                disabled: pending,
                label: (
                  <Row align="center" gapPx={6}>
                    <UiIcon name="house" size={14} />
                    <Text size={12.5} weight={explicitHa ? 500 : 600}>
                      Haus Hub
                    </Text>
                  </Row>
                ),
              },
              {
                value: 'home-assistant',
                testId: 'hub-explicit-ha',
                disabled: pending,
                label: (
                  <Row align="center" gapPx={6}>
                    <UiIcon name="wifi" size={14} />
                    <Text size={12.5} weight={explicitHa ? 600 : 500}>
                      Home Assistant
                    </Text>
                  </Row>
                ),
              },
            ]}
            onValueChange={(next) => {
              const wantsHa = next === 'home-assistant';
              if (wantsHa !== explicitHa) onToggleExplicitHa(wantsHa);
            }}
          />
        </Box>
      )}

      <Stack gapPx={10} style={{ layout: { width: pct(100) } }}>
        <Row justify="between" align="center" gapPx={8} style={{ layout: { width: pct(100) } }}>
          <Row gapPx={7} align="center">
            {scanning ? (
              <HausSpinner size={13} label="Scanning" />
            ) : (
              <UiIcon name="radio" size={13} />
            )}
            <Text
              size={10.5}
              weight={600}
              tone="muted"
              style={{ typography: { size: 10.5, weight: 600, letterSpacing: 0.08 } }}
            >
              {scanning
                ? explicitHa
                  ? 'LOOKING FOR HOME ASSISTANT…'
                  : 'LOOKING FOR HOMES & HAUS HUBS…'
                : primaryHomes.length > 0
                  ? explicitHa
                    ? 'FOUND ON YOUR NETWORK'
                    : 'HOMES ON YOUR NETWORK'
                  : standaloneHubs.length > 0
                    ? 'NEW HUBS READY FOR SETUP'
                    : 'LOCAL NETWORK'}
            </Text>
          </Row>
          {onScan && (
            <HausButton
              id="hub-discover"
              variant="plain"
              size="sm"
              icon={<UiIcon name="refresh-cw" size={13} />}
              disabled={pending || scanning}
              onPress={onScan}
            >
              {scanning ? 'Scanning…' : 'Rescan'}
            </HausButton>
          )}
        </Row>

        {!hasDiscovered ? (
          <DiscoveryEmptyCard scanning={scanning} explicitHa={explicitHa} />
        ) : (
          <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
            {primaryHomes.map((server) => (
              <DiscoveredHomeCard
                key={server.id || server.url}
                server={server}
                explicitHa={explicitHa}
                isCurrent={isCurrentServer(server.url)}
                disabled={pending}
                onSelect={() => onSubmit(server.url, server)}
              />
            ))}

            {standaloneHubs.length > 0 && (
              <Stack
                gapPx={8}
                style={{
                  layout: {
                    width: pct(100),
                    padding: insets(primaryHomes.length > 0 ? 6 : 0, 0, 0, 0),
                  },
                }}
              >
                {primaryHomes.length > 0 && (
                  <Text
                    size={10.5}
                    weight={600}
                    tone="muted"
                    style={{ typography: { size: 10.5, weight: 600, letterSpacing: 0.08 } }}
                  >
                    NEW HUBS READY FOR SETUP
                  </Text>
                )}
                {standaloneHubs.map((server) => (
                  <DiscoveredHomeCard
                    key={server.id || server.url}
                    server={server}
                    explicitHa={explicitHa}
                    isCurrent={isCurrentServer(server.url)}
                    disabled={pending}
                    onSelect={() => onSubmit(server.url, server)}
                  />
                ))}
                {primaryHomes.length > 0 && (
                  <Text
                    size={11.5}
                    tone="muted"
                    style={{ typography: { size: 11.5, lineHeight: 1.45 } }}
                  >
                    Want to add a new Hub to your existing Home? Open your Home first, then go to
                    Servers → Add Hub.
                  </Text>
                )}
              </Stack>
            )}
          </Stack>
        )}
      </Stack>

      <SectionDivider label={hasDiscovered ? 'Or enter address manually' : 'Connect by address'} />

      <Stack gapPx={10} style={{ layout: { width: pct(100) } }}>
        <OnboardingField
          id="hub-url"
          label={explicitHa ? 'Home Assistant address' : 'Home or Hub address'}
          icon="globe"
          value={url}
          placeholder={explicitHa ? 'http://homeassistant.local:8123' : 'http://192.168.4.44:8790'}
          hint={
            explicitHa
              ? 'You’ll sign in securely in your browser. No API token needed.'
              : 'Connecting to any Hub in a Home automatically links you to the full Hub network.'
          }
          maxLength={2048}
          disabled={pending}
          customStyle={fieldStyle}
          onChange={onUrlChange}
          onSubmit={() => {
            if (!submitDisabled) onSubmit(url);
          }}
        />

        {notice && !error && <OnboardingAlert tone="warning" role="status" message={notice} />}
        {error && <OnboardingAlert tone="critical" message={error} />}

        <HausButton
          id="hub-connect"
          variant="filled"
          fullWidth
          loading={pending}
          disabled={submitDisabled}
          onPress={() => onSubmit(url)}
        >
          {pending ? 'Connecting…' : explicitHa ? 'Connect Home Assistant' : 'Connect'}
          <UiIcon name="arrow-right" size={15} />
        </HausButton>
      </Stack>

      {onClose && (
        <Row justify="center" style={{ layout: { width: pct(100) } }}>
          <HausButton id="hub-close" variant="plain" size="sm" disabled={pending} onPress={onClose}>
            {cancelLabel}
          </HausButton>
        </Row>
      )}
    </Stack>
  );
}

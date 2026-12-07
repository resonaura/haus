/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { colorToken, corners, insets, pct } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { HausButton, Row, Text } from '../../primitives/index.js';
import type { UniversalMediaWorkspaceProps } from './media-workspace.js';

export function SystemAudioBanner({
  systemDriverStatus,
  onInstallSystemDriver,
  onSelectSystemAudioAsDefault,
  onRestorePreviousOsOutput,
}: Pick<
  UniversalMediaWorkspaceProps,
  | 'systemDriverStatus'
  | 'onInstallSystemDriver'
  | 'onSelectSystemAudioAsDefault'
  | 'onRestorePreviousOsOutput'
>) {
  const isInstallingDriver = systemDriverStatus?.state === 'installing';
  const needsDriverInstall =
    systemDriverStatus &&
    (systemDriverStatus.state === 'bundled-uninstalled' ||
      systemDriverStatus.state === 'not-installed' ||
      systemDriverStatus.state === 'degraded');

  const driverReadyIdle =
    Boolean(systemDriverStatus) &&
    !needsDriverInstall &&
    !isInstallingDriver &&
    !systemDriverStatus?.isDefaultOutput &&
    Boolean(systemDriverStatus?.coreAudioPresent) &&
    Boolean(onSelectSystemAudioAsDefault);

  return (
    <>
      {systemDriverStatus &&
        (needsDriverInstall ||
          isInstallingDriver ||
          systemDriverStatus.isDefaultOutput ||
          driverReadyIdle) && (
          <Row
            id="system-audio-driver-banner"
            justify="between"
            align="center"
            gapPx={10}
            wrap
            style={{
              layout: { width: pct(100), padding: insets(7, 12) },
              material: new SolidMaterial(colorToken('surfaceSecondary')),
              border: { width: 1, color: colorToken('borderSubtle') },
              corners: corners(12),
            }}
          >
            <Row align="center" gapPx={8} wrap style={{ layout: { flexGrow: 1, flexShrink: 1 } }}>
              <Text size={12} weight={600}>
                {isInstallingDriver
                  ? 'Installing Haus Audio driver…'
                  : needsDriverInstall
                    ? 'Enable Haus Audio system output'
                    : systemDriverStatus.isDefaultOutput
                      ? 'Haus Audio active'
                      : 'Haus Audio ready'}
              </Text>
              <Text size={11} tone="muted">
                {systemDriverStatus.lastError
                  ? `Error: ${systemDriverStatus.lastError}`
                  : isInstallingDriver
                    ? 'Approve the macOS prompt to install HausAudio.driver.'
                    : needsDriverInstall
                      ? 'Install the driver to route computer audio to any room.'
                      : systemDriverStatus.isDefaultOutput
                        ? 'System audio is routed through Haus.'
                        : 'Route any app audio to your home speakers.'}
              </Text>
              {systemDriverStatus.capture && (
                <Text id="system-audio-backend" size={10} tone="muted" mono>
                  {`${systemDriverStatus.capture.sampleRate} Hz · ${systemDriverStatus.capture.channels} ch · IPC ${systemDriverStatus.capture.ipcAbiVersion ?? '?'}`}
                </Text>
              )}
            </Row>
            <Row gapPx={6} align="center">
              {needsDriverInstall && onInstallSystemDriver && (
                <HausButton
                  id="install-haus-audio-driver"
                  size="sm"
                  variant="filled"
                  onPress={onInstallSystemDriver}
                >
                  Install Driver
                </HausButton>
              )}
              {driverReadyIdle && onSelectSystemAudioAsDefault && (
                <HausButton
                  id="select-haus-audio-output"
                  size="sm"
                  variant="plain"
                  onPress={onSelectSystemAudioAsDefault}
                >
                  <Text size={11.5} weight={500}>
                    Route System Audio
                  </Text>
                </HausButton>
              )}
              {systemDriverStatus.isDefaultOutput && onRestorePreviousOsOutput && (
                <HausButton
                  id="restore-system-audio-output"
                  size="sm"
                  variant="plain"
                  onPress={onRestorePreviousOsOutput}
                >
                  <Text size={11.5} weight={500}>
                    Restore OS Output
                  </Text>
                </HausButton>
              )}
            </Row>
          </Row>
        )}
    </>
  );
}

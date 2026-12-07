/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Button, Toolbar, ToolbarGroup, useHausDialogClose } from '../../primitives/index.js';
import type { ToolbarEntry, ToolbarItem } from '../../primitives/index.js';
import type { UiIconName } from '../icons.js';
import { CameraControlIcon } from './chrome/glyph.js';
import { useCameraControlGlass } from './surfaces.js';
import { CameraChromeScope } from './chrome/context.js';

function createUiIcon(name: UiIconName) {
  return <CameraControlIcon name={name} />;
}

export function CameraToolButton({
  id,
  icon,
  label,
  active = false,
  disabled = false,
  className,
  onPress,
}: {
  readonly id?: string;
  readonly icon: UiIconName;
  readonly label: string;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onPress: () => void;
}) {
  const material = useCameraControlGlass();
  const control = (
    <Button
      id={id}
      variant="glass"
      size="lg"
      style={{ material }}
      icon={<CameraControlIcon name={icon} />}
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      className={className}
      onPress={onPress}
    />
  );
  const region =
    id === 'dialog-close'
      ? 'close'
      : id === 'camera-settings-toggle'
        ? 'settings'
        : id === 'camera-ptz-toggle'
          ? 'ptz'
          : undefined;
  return region ? <CameraChromeScope name={region}>{control}</CameraChromeScope> : control;
}

/** Camera modal close button that triggers the enclosing dialog's smooth exit transition. */
export function CameraCloseButton({
  id,
  className,
  onClose,
}: {
  readonly id?: string;
  readonly className?: string;
  readonly onClose: () => void;
}) {
  const closeDialog = useHausDialogClose() ?? onClose;
  return (
    <CameraToolButton
      id={id}
      icon="x"
      label="Close dialog"
      className={className}
      onPress={closeDialog}
    />
  );
}

export function CameraToolbar({
  className,
  fill,
  muted,
  muteDisabled,
  muteLabel,
  playing,
  extras,
  fullscreen,
  onTogglePlay,
  onToggleMute,
  onToggleFill,
  onToggleFullscreen,
}: {
  readonly className?: string;
  readonly fill: boolean;
  readonly muted?: boolean;
  readonly muteDisabled?: boolean;
  readonly muteLabel?: string;
  readonly playing?: boolean;
  readonly extras?: readonly ToolbarEntry[];
  readonly fullscreen?: boolean;
  readonly onTogglePlay?: () => void;
  readonly onToggleMute?: () => void;
  readonly onToggleFill: () => void;
  readonly onToggleFullscreen?: () => void;
}) {
  const material = useCameraControlGlass();
  const items: ToolbarItem[] = [];
  if (onTogglePlay) {
    items.push({
      id: 'camera-toolbar-play',
      icon: createUiIcon(playing ? 'pause' : 'play'),
      label: playing ? 'Pause recording' : 'Play recording',
      onSelect: onTogglePlay,
    });
  }
  items.push(
    {
      id: 'camera-mute-toggle',
      icon: createUiIcon(muted || muteDisabled ? 'volume-x' : 'volume-2'),
      label: muteLabel ?? (muted ? 'Unmute camera' : 'Mute camera'),
      disabled: muteDisabled || !onToggleMute,
      onSelect: onToggleMute,
    },
    {
      id: 'camera-fill-toggle',
      icon: createUiIcon(fill ? 'shrink' : 'scan'),
      label: fill ? 'Fit video inside viewer' : 'Fill viewer with video',
      pressed: fill,
      onSelect: onToggleFill,
    },
  );
  if (onToggleFullscreen) {
    items.push({
      id: 'camera-fullscreen-toggle',
      icon: createUiIcon(fullscreen ? 'minimize' : 'expand'),
      label: fullscreen ? 'Exit full screen' : 'Full screen camera',
      onSelect: onToggleFullscreen,
    });
  }

  return (
    <Toolbar
      className={className}
      size="lg"
      items={[
        <CameraChromeScope key="tools" name="tools">
          <ToolbarGroup size="lg" style={{ material }}>
            {items.map((item) => (
              <Button
                key={item.id}
                id={item.id}
                size="lg"
                variant="plain"
                icon={item.icon}
                title={item.label}
                aria-label={item.label}
                aria-pressed={item.pressed}
                disabled={item.disabled}
                onPress={item.onSelect}
              />
            ))}
          </ToolbarGroup>
        </CameraChromeScope>,
        ...(extras ?? []),
      ]}
    />
  );
}

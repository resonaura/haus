/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Button, Toolbar } from '../../primitives/index.js';
import type { ToolbarEntry, ToolbarItem } from '../../primitives/index.js';
import type { UiIconName } from '../icons.js';
import { CameraControlIcon } from './chrome/glyph.js';
import { useCameraControlGlass } from './surfaces.js';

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
  return (
    <Button
      id={id}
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
      groupStyle={{ material }}
      items={[items, ...(extras ?? [])]}
    />
  );
}

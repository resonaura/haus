/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useTouchBar } from '@haus/touchbar/react';
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  Box,
  HausDialog,
  Popover,
  Row,
  Stack,
  Text,
  useHausDialogAnimating,
  useHausDialogClose,
  useHausDialogClosing,
  useHausUi,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import {
  CameraStageBackdrop,
  CameraSurfaceTheme,
  CameraViewMode,
  CameraViewPicker,
} from './chrome.js';
import { CameraCloseButton, CameraToolbar, CameraToolButton } from './toolbar.js';
import { CameraChromeContrast } from './chrome/contrast.js';
import { CameraChromeScope, CameraContrastContext } from './chrome/context.js';

interface CameraModalViewProps {
  readonly title: string;
  readonly roomName?: string;
  readonly statusTag?: string;
  readonly view: CameraViewMode;
  readonly hasSelection: boolean;
  readonly calendar: ReactNode;
  readonly playing?: boolean;
  readonly muted?: boolean;
  readonly muteDisabled?: boolean;
  readonly muteLabel?: string;
  readonly fill: boolean;
  readonly hasPtz: boolean;
  readonly ptzOpen: boolean;
  readonly settingsOpen: boolean;
  readonly viewport: ReactNode;
  readonly overlayTimeline: ReactNode;
  readonly eventsSheet: ReactNode;
  readonly ptzPanel?: ReactNode;
  readonly talkControl?: ReactNode;
  readonly settingsPanel: ReactNode;
  readonly onSelectView: (view: CameraViewMode) => void;
  readonly onTogglePlay?: () => void;
  readonly onToggleFullscreen?: () => void;
  readonly onTogglePtz: () => void;
  readonly onToggleMute?: () => void;
  readonly onToggleFill: () => void;
  readonly onToggleSettings: () => void;
  readonly onDismissDrawers: () => void;
  readonly onClose: () => void;
}

function CameraModalSurface({
  title,
  view,
  hasSelection,
  calendar,
  playing,
  muted,
  muteDisabled,
  muteLabel,
  fill,
  hasPtz,
  ptzOpen,
  settingsOpen,
  viewport,
  overlayTimeline,
  eventsSheet,
  ptzPanel,
  settingsPanel,
  talkControl,
  onSelectView,
  onTogglePlay,
  onToggleFullscreen,
  onTogglePtz,
  onToggleMute,
  onToggleFill,
  onToggleSettings,
  onDismissDrawers,
  onClose,
  contrast,
  reducedTransparency,
}: CameraModalViewProps & {
  readonly contrast: CameraChromeContrast;
  readonly reducedTransparency: boolean;
}) {
  const closeDialog = useHausDialogClose() ?? onClose;
  const closing = useHausDialogClosing();
  const animating = useHausDialogAnimating();
  const dismissDrawersRef = useRef(onDismissDrawers);
  dismissDrawersRef.current = onDismissDrawers;

  useEffect(() => {
    if (closing) dismissDrawersRef.current();
  }, [closing]);

  useTouchBar(
    {
      title,
      items: [
        { id: 'live', label: 'Live', selected: view === 'live' && !hasSelection },
        { id: 'events', label: 'Events', selected: view === 'events' },
        ...(hasSelection && onTogglePlay
          ? [{ id: 'play', label: playing ? 'Pause' : 'Play' }]
          : []),
        { id: 'settings', label: 'Settings', selected: settingsOpen },
        { id: 'close', label: 'Close camera' },
      ],
    },
    (id) => {
      if (id === 'live') onSelectView(CameraViewMode.Live);
      else if (id === 'events') onSelectView(CameraViewMode.Events);
      else if (id === 'play') onTogglePlay?.();
      else if (id === 'settings') onToggleSettings();
      else if (id === 'close') closeDialog();
    },
    30,
  );

  const setViewportBounds = useCallback(
    (bounds: { x: number; y: number; width: number; height: number }) =>
      contrast.setViewport(bounds),
    [contrast],
  );

  useEffect(() => {
    contrast.setPaused(animating);
  }, [contrast, animating]);

  return (
    <CameraContrastContext.Provider value={reducedTransparency ? undefined : contrast}>
      <Box
        onBoundsChange={reducedTransparency ? undefined : setViewportBounds}
        style={{
          layout: { position: 'relative', width: pct(100), height: pct(100), overflow: 'hidden' },
          material: new SolidMaterial(rgba(8, 8, 8, 1)),
        }}
      >
        {/* Layer 1: Full-bleed video / snapshot stage */}
        <Box
          style={{
            layout: { position: 'absolute', inset: insets(0), width: pct(100), height: pct(100) },
          }}
        >
          {view === 'events' && !hasSelection ? (
            <Stack
              align="center"
              gapPx={10}
              style={{ layout: { width: pct(100), padding: { top: px(150) } } }}
            >
              <UiIcon name="video" size={32} color="rgba(255, 255, 255, 0.42)" />
              <Text size={12.5} style={{ typography: { color: rgba(255, 255, 255, 0.48) } }}>
                Choose a recorded moment
              </Text>
            </Stack>
          ) : (
            viewport
          )}
        </Box>

        <CameraStageBackdrop />

        {/* Layer 2: Bottom timeline overlay OR expanded Events sheet */}
        {view === 'live' ? (
          <Box
            style={{
              layout: {
                position: 'absolute',
                inset: { bottom: px(22), left: px(24), right: px(24) },
              },
            }}
          >
            {overlayTimeline}
          </Box>
        ) : (
          <Box
            style={{
              layout: {
                position: 'absolute',
                inset: { bottom: px(18), left: px(20), right: px(20) },
                maxHeight: pct(46),
                minHeight: px(0),
                overflowY: 'scroll',
              },
            }}
          >
            {eventsSheet}
          </Box>
        )}

        {/* Layer 4A: Floating top-left Live/Events control */}
        <Box style={{ layout: { position: 'absolute', inset: { top: px(20), left: px(24) } } }}>
          <CameraChromeScope name="view">
            <CameraViewPicker view={view} onChange={onSelectView} />
          </CameraChromeScope>
        </Box>

        {/* Layer 4B: Floating top-center recording date */}
        <Stack
          align="center"
          style={{
            layout: { position: 'absolute', inset: { top: px(20), left: px(0), right: px(0) } },
            pointerEvents: 'none',
          }}
        >
          <CameraChromeScope name="date">{calendar}</CameraChromeScope>
        </Stack>

        {/* Layer 4C: Floating top-right toolbar + settings + close */}
        <Box style={{ layout: { position: 'absolute', inset: { top: px(20), right: px(24) } } }}>
          <>
            <Row align="center" gapPx={10}>
              <CameraToolbar
                fill={fill}
                muted={muted}
                muteDisabled={muteDisabled}
                muteLabel={muteLabel}
                playing={playing}
                onTogglePlay={hasSelection ? onTogglePlay : undefined}
                onToggleMute={onToggleMute}
                onToggleFill={onToggleFill}
                onToggleFullscreen={onToggleFullscreen}
                extras={
                  !hasSelection
                    ? [
                        talkControl,
                        ...(hasPtz
                          ? [
                              <Popover
                                key="ptz"
                                baseId="camera-ptz"
                                open={ptzOpen}
                                onOpenChange={(next) => {
                                  if (next !== ptzOpen) onTogglePtz();
                                }}
                                minWidth={208}
                                maxHeight={350}
                                paddingPx={14}
                                align="end"
                                trigger={
                                  <CameraToolButton
                                    id="camera-ptz-toggle"
                                    icon="move"
                                    label="Camera controls"
                                    active={ptzOpen}
                                    onPress={onTogglePtz}
                                  />
                                }
                              >
                                {ptzPanel}
                              </Popover>,
                            ]
                          : []),
                      ]
                    : undefined
                }
              />
              <Row align="center" gapPx={10}>
                <Popover
                  baseId="camera-settings"
                  open={settingsOpen}
                  onOpenChange={(next) => {
                    if (next !== settingsOpen) onToggleSettings();
                  }}
                  minWidth={350}
                  maxHeight={640}
                  paddingPx={20}
                  align="end"
                  trigger={
                    <CameraToolButton
                      id="camera-settings-toggle"
                      icon="settings-2"
                      label="Camera settings"
                      active={settingsOpen}
                      onPress={onToggleSettings}
                    />
                  }
                >
                  {settingsPanel}
                </Popover>
                <CameraCloseButton id="dialog-close" onClose={onClose} />
              </Row>
            </Row>
          </>
        </Box>
      </Box>
    </CameraContrastContext.Provider>
  );
}

export function CameraModalView(props: CameraModalViewProps) {
  const contrast = useMemo(() => new CameraChromeContrast(), []);
  const {
    viewport: { reducedTransparency },
  } = useHausUi();
  return (
    <CameraSurfaceTheme>
      <HausDialog
        size="cover"
        chromeless
        title={props.title}
        backdrop="dim"
        motion="zoom"
        onClose={props.onClose}
      >
        <CameraModalSurface
          {...props}
          contrast={contrast}
          reducedTransparency={reducedTransparency}
        />
      </HausDialog>
    </CameraSurfaceTheme>
  );
}

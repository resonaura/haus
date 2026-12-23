/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useTouchBar } from '@kgx/touchbar/react';
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { insets, pct, px, rgba } from '@kgx/ir';
import { SolidMaterial } from '@kgx/ir';
import {
  Box,
  KgxDialog,
  Popover,
  Row,
  Stack,
  Text,
  useAdaptive,
  useKgxDialogAnimating,
  useKgxDialogClose,
  useKgxDialogClosing,
  useKgxUi,
} from '@kgx/ui';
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

/** Below this the picker, the date and the tools do not fit next to each other. */
const ONE_ROW = 900;
/** Below this not even the picker and the date do. */
const TWO_ROWS = 480;
/** From one row of controls to the next. */
const ROW = 58;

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
  const closeDialog = useKgxDialogClose() ?? onClose;
  const closing = useKgxDialogClosing();
  const { viewport: window } = useKgxUi();
  const safeTop = useAdaptive((environment) => environment.safeArea.top);
  const narrow = window.width < ONE_ROW;
  const side = narrow ? 16 : 24;
  const top = 20 + safeTop;
  // The tools keep the corner that a hand looks for them in, and the rest moves under them.
  const under = narrow ? top + ROW : top;
  const phone = window.width < TWO_ROWS;
  const animating = useKgxDialogAnimating();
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
        <Box
          style={{ layout: { position: 'absolute', inset: { top: px(under), left: px(side) } } }}
        >
          <CameraChromeScope name="view">
            <CameraViewPicker view={view} onChange={onSelectView} />
          </CameraChromeScope>
        </Box>

        {/* Layer 4B: Floating recording date, at the top in the middle or in a row of its own */}
        <Stack
          align={phone ? 'start' : narrow ? 'end' : 'center'}
          style={{
            layout: {
              position: 'absolute',
              inset: {
                top: px(phone ? under + ROW : under),
                left: px(phone ? side : 0),
                right: px(narrow ? side : 0),
              },
            },
            pointerEvents: 'none',
          }}
        >
          <CameraChromeScope name="date">{calendar}</CameraChromeScope>
        </Stack>

        {/* Layer 4C: Floating top-right toolbar + settings + close */}
        <Box style={{ layout: { position: 'absolute', inset: { top: px(top), right: px(side) } } }}>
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
  } = useKgxUi();
  return (
    <CameraSurfaceTheme>
      <KgxDialog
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
      </KgxDialog>
    </CameraSurfaceTheme>
  );
}

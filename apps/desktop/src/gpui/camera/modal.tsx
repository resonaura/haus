import type { CameraPreviewSnapshot } from '../../shared/camera.js';
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  activeCameraCalendarDay,
  recordingDay,
  recordingDayRange,
  resolveCalendarTimelineTarget,
  nextRecording,
  type CameraDeviceConfig,
  type CameraEvent,
} from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import { deviceDisplayName } from '@haus/ha/view/device-name';
import type { Preferences } from '@haus/ha/view/preferences';
import type { HausAccessory } from '@haus/ha/view/types';
import {
  CameraEventsSheet,
  CameraTalkControl,
  CameraModalView,
  CameraOverlayTimeline,
  CameraPtzPanel,
  CameraRecordingCalendar,
  CameraViewMode,
  cameraEventItems,
  cameraRecordingClock,
  useCameraAudio,
} from '@haus/ui/components';
import { CameraSourceGrace, cameraSourceAvailable } from '../../shared/camera/source-grace.js';
import type { DeviceControl } from '../home/cards.js';
import { availableAction } from '../home/model.js';
import { CameraSettingsTabContent } from './modal-settings.js';
import {
  CameraModalViewport,
  createDemoCameraConfig,
  formatManualRecordingError,
  resolveCameraViewSelection,
} from './modal-stage.js';
import { demoCameraPreviewSrc } from './preview-image.js';
import type { GpuiCameraStreams } from './stream.js';
import type { GpuiCameraApi } from './transport.js';
import { useNativeCameraPlayback } from './playback.js';
import { useCameraHistory } from './history.js';
import { useRelatedCameraControls } from './related.js';

export function GpuiCameraModal({
  cameraId,
  snapshot,
  preferences,
  allAccessories,
  demo,
  disabled,
  streaming,
  cameraApi,
  fetchSnapshot,
  onControl,
  onPreferencesPatch,
  onClose,
  onToggleFullscreen,
}: {
  readonly cameraId: string;
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly allAccessories: readonly HausAccessory[];
  readonly demo?: boolean;
  readonly disabled: boolean;
  readonly streaming?: { readonly hub: string; readonly streams: GpuiCameraStreams };
  readonly cameraApi?: GpuiCameraApi;
  readonly fetchSnapshot?: (id: string) => Promise<CameraPreviewSnapshot | null>;
  readonly onControl: DeviceControl;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onClose: () => void;
  readonly onToggleFullscreen?: () => void;
}) {
  const cameraEntity = snapshot.states.find((item) => item.entity_id === cameraId);
  const cameraAccessory = allAccessories.find(
    (item) => item.primaryEntityId === cameraId || item.entityIds.includes(cameraId),
  );
  const area = snapshot.areas.find((item) => item.area_id === cameraAccessory?.areaId);
  const rawTitle =
    cameraAccessory?.name ??
    (typeof cameraEntity?.attributes.friendly_name === 'string'
      ? cameraEntity.attributes.friendly_name
      : cameraId);
  const title = deviceDisplayName(rawTitle, area?.name, 'Camera');
  const demoScene =
    typeof cameraEntity?.attributes.demo_scene === 'string'
      ? cameraEntity.attributes.demo_scene
      : undefined;
  const entityState = cameraEntity?.state ?? 'unavailable';
  const sourceGrace = useRef<CameraSourceGrace | null>(null);
  if (!sourceGrace.current)
    sourceGrace.current = new CameraSourceGrace(demo ? 'idle' : entityState);
  const [available, setAvailable] = useState(
    () => Boolean(demo) || cameraSourceAvailable(entityState),
  );
  useEffect(() => {
    const grace = sourceGrace.current;
    if (!grace) return;
    const observed = grace.observe(entityState, performance.now());
    setAvailable(Boolean(demo) || observed);
    if (!demo && ['unknown', 'unavailable'].includes(entityState) && observed) {
      const timer = setTimeout(() => {
        setAvailable(grace.observe(entityState, performance.now()));
      }, grace.remaining(performance.now()));
      return () => clearTimeout(timer);
    }
  }, [demo, entityState]);

  const [view, setView] = useState<CameraViewMode>(CameraViewMode.Live);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [ptzOpen, setPtzOpen] = useState(false);
  const [fill, setFill] = useState(true);
  const [day, setDay] = useState(() => recordingDay(Date.now()));
  const [followRevision, setFollowRevision] = useState(0);
  const [scrollTarget, setScrollTarget] = useState<{
    readonly revision: number;
    readonly eventId?: string;
  }>();
  const jumpSeq = useRef(0);
  const [kind, setKind] = useState('all');
  const [selectedRecording, setSelectedRecording] = useState<CameraEvent>();
  const {
    liveState,
    setLiveState,
    playing,
    setPlaying,
    liveFrames,
    recordingFrames,
    seconds,
    seekTo,
    onTimeUpdate,
    readPlaybackClock,
    retry,
  } = useNativeCameraPlayback(cameraId, selectedRecording, streaming);
  const history = useCameraHistory(
    cameraId,
    cameraApi,
    Boolean(demo),
    day,
    view === CameraViewMode.Events,
    kind,
  );
  const { events, setEvents, loading: eventsLoading, error: eventsError, availability } = history;
  const [settings, setSettings] = useState<CameraDeviceConfig | undefined>(() =>
    demo ? createDemoCameraConfig(cameraId) : undefined,
  );
  const [recordBusy, setRecordBusy] = useState(false);
  const [snapshotSrc, setSnapshotSrc] = useState<string | null>(null);

  const talkPort = useMemo(
    () => (streaming && !demo ? streaming.streams.talk(streaming.hub, cameraId) : undefined),
    [streaming, cameraId, demo],
  );

  const today = recordingDay(Date.now());
  const calendarDay = activeCameraCalendarDay({
    selectedRecording,
    expanded: view === CameraViewMode.Events,
    eventsDay: day,
    today,
  });
  const loadRecordingMonth = useMemo(
    () =>
      cameraApi && !demo ? (month: string) => cameraApi.recordedDays(cameraId, month) : undefined,
    [cameraApi, cameraId, demo],
  );
  const markedDays = useMemo(
    () =>
      new Set(
        events
          .filter((event) => event.status === 'ready')
          .map((event) => recordingDay(event.startAt)),
      ),
    [events],
  );

  const { relatedEntities, ptzButtons, ptzAvailability, hasPtz } = useRelatedCameraControls(
    cameraAccessory,
    allAccessories,
  );
  const audio = useCameraAudio({
    sourceKey: selectedRecording?.id ?? cameraId,
    enabled: !demo && Boolean(streaming),
  });

  useEffect(() => {
    if (demo || (streaming && liveState === 'playing') || !fetchSnapshot || selectedRecording)
      return;
    let alive = true;
    const poll = () => {
      void fetchSnapshot(cameraId)
        .then((next) => {
          if (alive && next) setSnapshotSrc(typeof next === 'string' ? next : next.image);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [cameraId, demo, fetchSnapshot, selectedRecording, streaming, liveState]);

  useEffect(() => {
    if (demo || !cameraApi) return;
    let active = true;
    const timer = setTimeout(() => {
      void cameraApi.loadSettings(cameraId).then(
        (loaded) => {
          if (active && loaded) setSettings(loaded);
        },
        () => undefined,
      );
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [demo, cameraApi, cameraId]);

  const portableEvents = useMemo(
    () =>
      cameraEventItems(
        events,
        selectedRecording?.id,
        demo ? (_event, index) => demoCameraPreviewSrc(demoScene, index) : undefined,
      ),
    [events, selectedRecording?.id, demo, demoScene],
  );

  const reconnectPort = useMemo(
    () => (!demo ? cameraApi?.reconnect(cameraId) : undefined),
    [cameraApi, cameraId, demo],
  );

  if (!cameraEntity) return null;
  const viewport = (
    <CameraModalViewport
      cameraId={cameraId}
      reconnectPort={reconnectPort}
      title={title}
      demoScene={demoScene}
      demo={demo}
      available={available}
      playing={playing}
      liveState={liveState}
      fill={fill}
      selectedRecording={selectedRecording}
      streaming={streaming}
      activeSnapshot={snapshotSrc}
      liveFrames={liveFrames}
      recordingFrames={recordingFrames}
      onStateChange={setLiveState}
      onTimeUpdate={onTimeUpdate}
      muted={audio.muted}
      onAudioState={audio.onAudioState}
      onRetry={retry}
      onRecordingEnded={() => {
        const next = selectedRecording && nextRecording(events, selectedRecording.id);
        setSelectedRecording(next);
        if (next) seekTo(0, next);
        setPlaying(true);
        setLiveState('connecting');
      }}
    />
  );

  const dayRange = recordingDayRange(day);
  const dayLabel = new Date(`${day}T12:00:00`).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const activePortableEvent = portableEvents.find((item) => item.selected);

  const unavailableMessage = !demo
    ? !cameraApi
      ? 'Connect your Haus Hub to keep camera events in a private timeline.'
      : availability && !availability.installed
        ? 'Enable camera recording on your Haus Hub to save motion and object events locally.'
        : availability && availability.state && availability.state !== 'started'
          ? 'Recording will resume once your Haus Hub recording service is ready.'
          : undefined
    : undefined;

  const chooseEvent = (eventId: string) => {
    const chosen = events.find((item) => item.id === eventId);
    if (!chosen) return;
    jumpSeq.current++;
    setFollowRevision((value) => value + 1);
    setSelectedRecording(chosen);
    setView(CameraViewMode.Live);
    seekTo(0, chosen);
    setPlaying(true);
    setLiveState('connecting');
  };

  const selectView = (nextView: CameraViewMode) => {
    const action = resolveCameraViewSelection(
      { view, selectedRecording, liveState, playing },
      nextView,
    );
    if (action.type === 'noop') {
      if (nextView === CameraViewMode.Live) setFollowRevision((value) => value + 1);
      return;
    }
    if (action.type === 'retry') {
      retry();
      return;
    }
    setView(action.view);
    setSelectedRecording(action.selectedRecording);
    if (action.playing !== undefined) setPlaying(action.playing);
    if (action.liveState !== undefined) setLiveState(action.liveState);
  };

  const resetToLive = () => {
    jumpSeq.current++;
    setFollowRevision((value) => value + 1);
    setDay(recordingDay(Date.now()));
    selectView(CameraViewMode.Live);
  };

  const onCalendarChange = (nextDay: string) => {
    if (view === CameraViewMode.Events) {
      setDay(nextDay);
      return;
    }
    const seq = ++jumpSeq.current;
    void history.ensureDayLoaded(nextDay).then((loaded) => {
      if (jumpSeq.current !== seq) return;
      const target = resolveCalendarTimelineTarget(loaded, nextDay);
      setScrollTarget((previous) => ({
        revision: (previous?.revision ?? 0) + 1,
        eventId: target.kind === 'event' ? target.eventId : undefined,
      }));
    });
  };

  const clock = cameraRecordingClock(selectedRecording, seconds);

  const overlayTimeline = (
    <CameraOverlayTimeline
      playbackSeconds={seconds}
      readPlaybackClock={readPlaybackClock}
      onScrubStart={() => setPlaying(false)}
      onScrubEvent={(id, time, resume) => {
        const event = events.find((item) => item.id === id);
        if (!event) return;
        setSelectedRecording(event);
        seekTo(time, event);
        setPlaying(resume);
      }}
      thumbnailSource={
        streaming && !demo
          ? (id, signal) => streaming.streams.thumbnail(streaming.hub, id, signal)
          : undefined
      }
      events={portableEvents}
      offline={history.periods}
      hasEarlier={Boolean(history.older)}
      hasLater={Boolean(history.newer)}
      followRevision={followRevision}
      scrollTarget={scrollTarget}
      onEarlier={history.earlier}
      onLater={history.later}
      loading={eventsLoading}
      hasSelection={Boolean(selectedRecording)}
      playing={playing}
      selectedTimeClock={clock?.time}
      selectedDayClock={clock?.day}
      unavailableMessage={unavailableMessage}
      onTogglePlay={() => setPlaying((prev) => !prev)}
      onBackToLive={resetToLive}
      onSelectEvent={chooseEvent}
    />
  );

  const eventsSheet =
    view === CameraViewMode.Events ? (
      <CameraEventsSheet
        dayLabel={dayLabel}
        dayRange={dayRange}
        selectedKind={kind}
        events={portableEvents}
        loading={eventsLoading}
        error={eventsError}
        unavailableMessage={unavailableMessage}
        recordingBusy={recordBusy}
        canRecord={Boolean(
          !demo && cameraApi && availability?.installed && availability.state === 'started',
        )}
        selectedEvent={activePortableEvent}
        onSelectKind={setKind}
        onRecordNow={() => {
          if (!cameraApi || recordBusy) return;
          setRecordBusy(true);
          history.setError('');
          void cameraApi
            .startManualRecording(cameraId)
            .then((ev) => ev && setEvents((prev) => [ev, ...prev.filter((i) => i.id !== ev.id)]))
            .catch((err: unknown) => history.setError(formatManualRecordingError(err)))
            .finally(() => setRecordBusy(false));
        }}
        onOpenSettings={() => {
          setPtzOpen(false);
          setSettingsOpen(true);
        }}
        onSelectEvent={chooseEvent}
      />
    ) : null;

  const ptzPanel =
    hasPtz && ptzOpen ? (
      <CameraPtzPanel
        controls={ptzAvailability}
        disabled={disabled || Boolean(selectedRecording)}
        onPress={(key) => {
          const target = ptzButtons?.[key];
          if (target && availableAction(snapshot, target.entity_id, 'press')) {
            onControl(target.entity_id, 'press');
          }
        }}
      />
    ) : undefined;

  return (
    <CameraModalView
      title={title}
      view={view}
      hasSelection={Boolean(selectedRecording)}
      calendar={
        <CameraRecordingCalendar
          day={calendarDay}
          today={today}
          markedDays={markedDays}
          loadMonth={loadRecordingMonth}
          onChange={onCalendarChange}
        />
      }
      playing={playing}
      {...audio.toolbar}
      fill={fill}
      hasPtz={hasPtz}
      ptzOpen={ptzOpen}
      settingsOpen={settingsOpen}
      viewport={viewport}
      overlayTimeline={overlayTimeline}
      eventsSheet={eventsSheet}
      ptzPanel={ptzPanel}
      talkControl={
        talkPort && settings?.talkAvailable ? (
          <CameraTalkControl port={talkPort} available={settings.talkAvailable} />
        ) : undefined
      }
      settingsPanel={
        settingsOpen ? (
          <CameraSettingsTabContent
            cameraId={cameraId}
            title={title}
            cameraEntity={cameraEntity}
            cameraAccessory={cameraAccessory}
            roomName={area?.name}
            snapshot={snapshot}
            preferences={preferences}
            allAccessories={allAccessories}
            relatedEntities={relatedEntities}
            demo={demo}
            settings={settings}
            onSettingsChange={setSettings}
            cameraApi={cameraApi}
            onControl={onControl}
            onPreferencesPatch={onPreferencesPatch}
          />
        ) : null
      }
      onSelectView={selectView}
      onTogglePlay={() => setPlaying((prev) => !prev)}
      onToggleFullscreen={onToggleFullscreen}
      onTogglePtz={() => {
        setSettingsOpen(false);
        setPtzOpen((prev) => !prev);
      }}
      onToggleFill={() => setFill((prev) => !prev)}
      onToggleSettings={() => {
        setPtzOpen(false);
        setSettingsOpen((prev) => !prev);
      }}
      onDismissDrawers={() => {
        setPtzOpen(false);
        setSettingsOpen(false);
      }}
      onClose={onClose}
    />
  );
}

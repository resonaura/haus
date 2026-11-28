/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useState } from 'react';
import {
  cameraPtzButtons,
  demoCameraEvents,
  recordingDay,
  recordingDayRange,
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
  type CameraPtzControlAvailability,
  type CameraViewMode,
  cameraEventItems,
  cameraRecordingClock,
} from '@haus/ui/components';
import type { DeviceControl } from '../home/cards.js';
import { availableAction } from '../home/model.js';
import { CameraSettingsTabContent } from './modal-settings.js';
import {
  CameraModalViewport,
  cameraStatusTag,
  createDemoCameraConfig,
  formatManualRecordingError,
} from './modal-stage.js';
import { demoCameraPreviewSrc } from './preview-image.js';
import type { GpuiCameraStreams } from './stream.js';
import type { CameraServiceAvailability, GpuiCameraApi } from './transport.js';
import { useNativeCameraPlayback } from './playback.js';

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
  readonly fetchSnapshot?: (id: string) => Promise<string | null>;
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
  const available = cameraEntity
    ? !['unavailable', 'unknown', 'off'].includes(cameraEntity.state)
    : false;

  const [view, setView] = useState<CameraViewMode>('live');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [ptzOpen, setPtzOpen] = useState(false);
  const [fill, setFill] = useState(true);
  const [day, setDay] = useState(() => recordingDay(Date.now()));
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
  const [events, setEvents] = useState<CameraEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsError, setEventsError] = useState('');
  const [availability, setAvailability] = useState<CameraServiceAvailability>();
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

  const relatedAccessories = useMemo(() => {
    if (!cameraAccessory) return [];
    if (!cameraAccessory.deviceId) return [cameraAccessory];
    return allAccessories.filter((item) => item.deviceId === cameraAccessory.deviceId);
  }, [allAccessories, cameraAccessory]);

  const relatedEntities = useMemo(
    () => [
      ...new Map(
        relatedAccessories
          .flatMap((acc) => [acc.state, ...acc.secondaryEntities])
          .map((entity) => [entity.entity_id, entity]),
      ).values(),
    ],
    [relatedAccessories],
  );

  const ptzButtons = useMemo(() => cameraPtzButtons(relatedEntities), [relatedEntities]);
  const ptzAvailability: CameraPtzControlAvailability = {
    up: Boolean(ptzButtons?.up),
    down: Boolean(ptzButtons?.down),
    left: Boolean(ptzButtons?.left),
    right: Boolean(ptzButtons?.right),
    zoomIn: Boolean(ptzButtons?.zoomIn),
    zoomOut: Boolean(ptzButtons?.zoomOut),
    stop: Boolean(ptzButtons?.stop),
    home: Boolean(ptzButtons?.home),
  };
  const hasPtz = Boolean(ptzButtons);

  useEffect(() => {
    if (demo || (streaming && liveState === 'playing') || !fetchSnapshot || selectedRecording)
      return;
    let alive = true;
    const poll = () => {
      void fetchSnapshot(cameraId)
        .then((next) => {
          if (alive && next) setSnapshotSrc(next);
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
    if (demo) {
      if (day === today) {
        const list = demoCameraEvents(cameraId);
        setEvents(kind === 'all' ? list : list.filter((item) => item.kinds.includes(kind)));
      } else {
        setEvents([]);
      }
      setEventsLoading(false);
      setEventsError('');
      return;
    }
    if (!cameraApi) {
      setEventsLoading(false);
      return;
    }
    let active = true;
    let inFlight = false;
    setEventsLoading(true);
    setEventsError('');
    const { from, to } = recordingDayRange(day);
    const loadEvents = (initial: boolean) => {
      if (inFlight) return;
      inFlight = true;
      void cameraApi
        .availability()
        .then(async (avail) => {
          if (!active) return;
          setAvailability(avail);
          if (!avail.installed || avail.state !== 'started') {
            setEvents([]);
            return;
          }
          const list = await cameraApi.listEvents(cameraId, { from, to: to - 1, kind });
          if (active) setEvents(list);
        })
        .catch((err: unknown) => {
          if (active && initial) {
            setEventsError(err instanceof Error ? err.message : 'Failed to load events.');
          }
        })
        .finally(() => {
          inFlight = false;
          if (active && initial) setEventsLoading(false);
        });
    };
    loadEvents(true);
    const timer = setInterval(() => loadEvents(false), 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [demo, cameraApi, cameraId, day, today, kind]);

  useEffect(() => {
    if (demo || !cameraApi) return;
    let active = true;
    void cameraApi
      .loadSettings(cameraId)
      .then((loaded) => {
        if (active && loaded) setSettings(loaded);
      })
      .catch(() => undefined);
    return () => {
      active = false;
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

  if (!cameraEntity) return null;

  const statusTag = cameraStatusTag({
    selectedRecording,
    demo,
    available,
    entityState: cameraEntity.state,
    streaming: Boolean(streaming),
    liveState,
  });

  const viewport = (
    <CameraModalViewport
      cameraId={cameraId}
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
      onRetry={retry}
      onRecordingEnded={() => {
        const next = selectedRecording && nextRecording(events, selectedRecording.id);
        setSelectedRecording(next);
        if (next) seekTo(0, next);
        setPlaying(Boolean(next));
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
    setSelectedRecording(chosen);
    setView('live');
    seekTo(0, chosen);
    setPlaying(true);
    setLiveState('connecting');
  };

  const resetToLive = () => {
    setSelectedRecording(undefined);
    setLiveState('connecting');
    setPlaying(false);
    setDay(recordingDay(Date.now()));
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

  const eventsSheet = (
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
        setEventsError('');
        void cameraApi
          .startManualRecording(cameraId)
          .then((ev) => ev && setEvents((prev) => [ev, ...prev.filter((i) => i.id !== ev.id)]))
          .catch((err: unknown) => setEventsError(formatManualRecordingError(err)))
          .finally(() => setRecordBusy(false));
      }}
      onOpenSettings={() => {
        setPtzOpen(false);
        setSettingsOpen(true);
      }}
      onSelectEvent={chooseEvent}
    />
  );

  const ptzPanel = hasPtz ? (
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
      roomName={area?.name}
      statusTag={statusTag}
      view={view}
      hasSelection={Boolean(selectedRecording)}
      calendar={
        <CameraRecordingCalendar
          day={day}
          today={today}
          markedDays={markedDays}
          loadMonth={loadRecordingMonth}
          onChange={setDay}
        />
      }
      playing={playing}
      muted
      muteLabel="Camera audio output is unavailable in this native client."
      muteDisabled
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
      }
      onSelectView={(nextView) => {
        setView(nextView);
        if (nextView === 'live') {
          setLiveState('connecting');
          setSelectedRecording(undefined);
        }
      }}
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

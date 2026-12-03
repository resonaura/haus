/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import { px, rgba } from '../../ir/geometry.js';
import {
  Button,
  HausCalendar,
  HausPopover,
  Pressable,
  Stack,
  Text,
  ToolbarGroup,
} from '../../primitives/index.js';
import { CameraControlIcon, CameraControlText } from './chrome/glyph.js';
import { cameraPopupSurface, useCameraControlGlass } from './surfaces.js';

export function CameraRecordingCalendar({
  day,
  today,
  markedDays,
  loadMonth,
  onChange,
}: {
  readonly day: string;
  readonly today: string;
  readonly markedDays: ReadonlySet<string>;
  readonly loadMonth?: (month: string) => Promise<readonly string[]>;
  readonly onChange: (day: string) => void;
}) {
  const material = useCameraControlGlass();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(day.slice(0, 7));
  const [recorded, setRecorded] = useState<readonly string[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('ready');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (open) setMonth(day.slice(0, 7));
  }, [open, day]);
  useEffect(() => {
    if (!open || !loadMonth) return;
    let active = true;
    setRecorded([]);
    setStatus('loading');
    void loadMonth(month)
      .then((dates) => {
        if (!active) return;
        setRecorded(dates);
        setStatus('ready');
      })
      .catch(() => {
        if (active) setStatus('failed');
      });
    return () => {
      active = false;
    };
  }, [open, month, loadMonth, retry]);
  const shiftDay = (offset: number) => {
    const date = new Date(`${day}T12:00:00`);
    date.setDate(date.getDate() + offset);
    onChange(
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
    );
  };
  const dayButton = (next: boolean) => (
    <Button
      id={next ? 'camera-day-next' : 'camera-day-prev'}
      size="lg"
      variant="plain"
      icon={<CameraControlIcon name={next ? 'chevron-right' : 'chevron-left'} size={16} />}
      aria-label={next ? 'Next day' : 'Previous day'}
      disabled={next && day >= today}
      onPress={() => shiftDay(next ? 1 : -1)}
    />
  );
  return (
    <ToolbarGroup size="lg" style={{ material }}>
      {dayButton(false)}
      <HausPopover
        id="camera-calendar-popover"
        open={open}
        onOpenChange={setOpen}
        placement="bottom"
        style={cameraPopupSurface}
        trigger={
          <Button
            id="camera-calendar-toggle"
            size="lg"
            variant="plain"
            icon={<CameraControlIcon name="calendar" size={14} color="rgba(255, 255, 255, 0.78)" />}
            aria-label="Choose recording date"
            aria-expanded={open}
            onPress={() => setOpen((value) => !value)}
          >
            <CameraControlText>
              {new Date(`${day}T12:00:00`).toLocaleDateString([], {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </CameraControlText>
          </Button>
        }
      >
        <Stack gapPx={10} style={{ layout: { width: px(270) } }}>
          <HausCalendar
            dayShape="circle"
            ariaLabel="Recording date"
            value={day}
            maxDate={today}
            markedDates={new Set([...markedDays, ...recorded])}
            onMonthChange={setMonth}
            onChange={(date) => {
              onChange(date);
              setOpen(false);
            }}
          />
          <Text size={11} tone="muted" ariaLive="polite">
            {status === 'loading'
              ? 'Loading recording dates…'
              : status === 'failed'
                ? 'Some recording dates could not be loaded'
                : 'Days with recordings'}
          </Text>
          {status === 'failed' && (
            <Pressable
              ariaLabel="Retry recording dates"
              onActivate={() => setRetry((value) => value + 1)}
            >
              <Text size={12}>Try again</Text>
            </Pressable>
          )}
        </Stack>
      </HausPopover>
      {dayButton(true)}
    </ToolbarGroup>
  );
}

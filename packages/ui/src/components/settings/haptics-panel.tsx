/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  DEFAULT_HAPTICS,
  NOSPEAKER_NOTICE,
  type HapticPreferences,
  type HapticState,
} from '../../controls/haptics.js';
import {
  HausButton,
  HausSlider,
  HausSwitch,
  Row,
  Stack,
  Text,
  useHausUi,
} from '../../primitives/index.js';

const unavailable: HapticState = {
  preferences: DEFAULT_HAPTICS,
  capability: 'unsupported',
  description: 'Native trackpad feedback is unavailable in this client.',
};
const subscribe = () => () => undefined;

export function HapticSettingsPanel() {
  const { haptics } = useHausUi();
  const state = useSyncExternalStore(
    haptics?.subscribe ?? subscribe,
    haptics?.getSnapshot ?? (() => unavailable),
    haptics?.getSnapshot ?? (() => unavailable),
  );
  const touch = state.controls?.input === 'touch';
  const [error, setError] = useState(''),
    [pending, setPending] = useState(false);
  const [showLicense, setShowLicense] = useState(false);
  const [prefs, setPrefs] = useState(state.preferences);
  useEffect(() => setPrefs(state.preferences), [state.preferences]);
  if (!haptics) return null;
  const save = async (patch: Partial<HapticPreferences>) => {
    setPending(true);
    setError('');
    try {
      await haptics.update({ ...prefs, ...patch });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save feedback settings.');
    } finally {
      setPending(false);
    }
  };
  return (
    <Stack gapPx={12}>
      <Text size={16} weight={600}>
        Haptic feedback
      </Text>
      <Text size={12} tone="secondary">
        {touch
          ? 'Saved on this device. Power and lock actions use the system haptic engine.'
          : 'Saved on this computer. Power and lock actions follow your trackpad click, with distinct feedback for each action.'}
      </Text>
      <HausSwitch
        label="Haptic feedback"
        checked={prefs.enabled}
        disabled={pending}
        onChange={(enabled) => void save({ enabled })}
      />
      <HausSwitch
        label="Slider steps"
        checked={prefs.detents}
        disabled={pending || !prefs.enabled}
        onChange={(detents) => void save({ detents })}
      />
      <HausSwitch
        label={touch ? 'Power & lock feedback' : 'Trackpad feedback for power & locks'}
        checked={prefs.activation}
        disabled={pending || !prefs.enabled}
        onChange={(activation) => void save({ activation })}
      />
      {prefs.activation && (
        <>
          {state.controls?.profiles !== false && (
            <Row gapPx={8}>
              {(['relay', 'soft'] as const).map((style) => (
                <HausButton
                  key={style}
                  size="sm"
                  variant={prefs.style === style ? 'primary' : 'secondary'}
                  aria-pressed={prefs.style === style}
                  disabled={pending || !prefs.enabled}
                  onPress={() => void save({ style })}
                >
                  {style === 'relay' ? 'Relay click' : 'Soft click'}
                </HausButton>
              ))}
            </Row>
          )}
          {state.controls?.intensity !== false && (
            <HausSlider
              label="Strength"
              value={prefs.intensity}
              min={0.05}
              max={0.7}
              step={0.05}
              valueLabel={`${Math.round(prefs.intensity * 100)}%`}
              disabled={pending || !prefs.enabled}
              onChange={(intensity) => setPrefs({ ...prefs, intensity })}
              onChangeEnd={(intensity) =>
                void save({ intensity: Math.round(intensity * 100) / 100 })
              }
            />
          )}
          {state.controls?.delay !== false && (
            <HausSlider
              label="Delay after click"
              value={prefs.delayMs}
              min={0}
              max={60}
              step={2}
              valueLabel={`${prefs.delayMs} ms`}
              disabled={pending || !prefs.enabled}
              onChange={(delayMs) => setPrefs({ ...prefs, delayMs })}
              onChangeEnd={(delayMs) => void save({ delayMs })}
            />
          )}
        </>
      )}
      <Text size={11} tone="secondary" role="status">
        {state.description}
      </Text>
      <Text size={10} tone="secondary">
        Actuator technique: nospeaker by Cody Collier · MIT.
      </Text>
      <HausButton
        variant="ghost"
        size="sm"
        aria-expanded={showLicense}
        onPress={() => setShowLicense(!showLicense)}
      >
        nospeaker license
      </HausButton>
      {showLicense && (
        <Text size={10} tone="secondary">
          {NOSPEAKER_NOTICE}
        </Text>
      )}
      {error && (
        <Text role="alert" tone="critical">
          {error}
        </Text>
      )}
    </Stack>
  );
}

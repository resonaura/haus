/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { TvOnboarding } from '@haus/client/tv';
import { colorToken } from '@kgx/ir';
import { RemoteButton, RemotePanel, RemoteSection, RemoteText } from '@kgx/ui';
import { findHub, hubOrigin, hubPage, rememberedHub, rememberHub } from './address.js';
import { DemoScreen, Plain } from './frame.js';
import type { ScreenInput } from './input/index.js';
import { closeScreen, type ScreenPlatform } from './platform.js';

/** Is in the address of this page while the hub's page is in front of it. */
const AWAY = '#away';

const label = (origin: string): string => origin.replace(/^https?:\/\//, '');

/** Both makers want a question before the first page of an app closes it. */
function LeaveQuestion({
  onStay,
  onOther,
  onLeave,
}: {
  readonly onStay: () => void;
  readonly onOther?: () => void;
  readonly onLeave: () => void;
}) {
  return (
    <RemotePanel id="tv-leave" title="Leave Haus?" onClose={onStay}>
      <RemoteText size={13} lines={3} color={colorToken('textSecondary')}>
        Your home goes on without this TV.
      </RemoteText>
      <RemoteSection>
        <RemoteButton id="tv-leave-stay" label="Stay" wide preferred onPress={onStay} />
        <RemoteButton id="tv-leave-exit" label="Leave" tone="filled" wide onPress={onLeave} />
        {onOther && (
          <RemoteButton id="tv-leave-other" label="Use another hub" wide onPress={onOther} />
        )}
      </RemoteSection>
    </RemotePanel>
  );
}

/**
 * The page in the package of a TV. It knows one address and opens the hub's own page there, because
 * the hub lets browsers in with a cookie, and TVs keep none for the pages of a package.
 */
export function Launcher({
  platform,
  input,
  store = window.localStorage,
}: {
  readonly platform: ScreenPlatform;
  readonly input: ScreenInput;
  readonly store?: Storage;
}) {
  const [saved, setSaved] = useState(() => rememberedHub(store));
  const [asking, setAsking] = useState(() => window.location.hash === AWAY);
  const [looking, setLooking] = useState(false);
  const [demo, setDemo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef(0);

  const open = useCallback(
    async (address: string) => {
      const origin = hubOrigin(address);
      if (!origin) return setError('This is not an address of a hub.');
      const mine = ++attempt.current;
      setLooking(true);
      setError(null);
      const found = await findHub(origin);
      if (mine !== attempt.current) return;
      setLooking(false);
      if (!found)
        return setError(`No hub answers at ${label(origin)}. Is it on, and in this network?`);
      rememberHub(store, origin);
      setSaved(origin);
      window.location.replace(AWAY);
      window.location.assign(hubPage(origin, Date.now()));
    },
    [store],
  );

  useEffect(() => {
    if (saved && window.location.hash !== AWAY) void open(saved);
    // The page may have been kept as it was, and then it is only shown again.
    const back = () => {
      if (window.location.hash === AWAY) setAsking(true);
    };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
    // Only once: later an address is opened because somebody chose it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    input.onLeave(() => setAsking(true));
    return () => input.onLeave(undefined);
  }, [input]);

  if (demo && !asking) return <DemoScreen onLeave={() => setDemo(false)} />;
  return (
    <Plain>
      {asking ? (
        <LeaveQuestion
          onStay={() => {
            setAsking(false);
            if (window.location.hash === AWAY && saved) void open(saved);
          }}
          onOther={
            saved === undefined
              ? undefined
              : () => {
                  rememberHub(store, undefined);
                  setSaved(undefined);
                  setAsking(false);
                }
          }
          onLeave={() => closeScreen(platform)}
        />
      ) : (
        <TvOnboarding
          servers={saved ? [{ id: 'saved', name: 'Your hub', url: saved }] : []}
          scanning={looking}
          busy={looking}
          pairingUrl={null}
          error={
            error ??
            (saved ? null : 'A TV cannot search the network. Enter the address of the hub.')
          }
          onScan={() => {
            if (saved) void open(saved);
          }}
          onConnect={({ address }) => void open(address)}
          onCancelPairing={() => undefined}
          onExploreDemo={() => setDemo(true)}
        />
      )}
    </Plain>
  );
}

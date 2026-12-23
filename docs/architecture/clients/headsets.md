<!-- SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. -->

# Headsets

Haus on Meta Quest and on Apple Vision Pro is the app of the phone and the tablet in a flat window.
No headset has run it yet: **`HIL_REQUIRED`**. What comes after a flat window is in
[spatial.md](spatial.md).

| Device           | What runs there                     | Made by                                 |
| ---------------- | ----------------------------------- | --------------------------------------- |
| Meta Quest       | Its own Android app, `EXPO_QUEST=1` | `apps/mobile/plugins/horizon.js`        |
| Apple Vision Pro | The app of the iPad, as it is       | `supportsTablet` in `app.json`, nothing |

The documentation was read on 2026-12-23. Read it again before an upload to a store.

## Meta Quest

What the finished app says, and where Meta asks for it. `apps/mobile/e2e/manifest.ts` reads it from
the APK in CI, because libraries add permissions and services of their own.

| In the app                                                | Why                                                                                                                                                                                    |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minSdkVersion` 32, `targetSdkVersion` of Expo (36)       | [Release manifest][release]: 29–34, and 34–37 for a panel                                                                                                                              |
| `com.oculus.supportedDevices` with every current headset  | [Release manifest][release]. Others run it in a compatible mode                                                                                                                        |
| `headtracking` with `required="false"`                    | [Release manifest][release]: a panel does not need it                                                                                                                                  |
| `installLocation="auto"`, `excludeFromRecents="true"`     | [Release manifest][release]                                                                                                                                                            |
| `<layout>` 1024 × 640 dp, at least 360 × 500 dp           | [Panels][panels]. The pages are made for 360 dp and wider                                                                                                                              |
| No `com.oculus.intent.category.VR`                        | [Manifest][manifest]: with it, the app is a place and no panel                                                                                                                         |
| No Google Play services and no Firebase                   | [Porting][port]: Horizon OS has none                                                                                                                                                   |
| No `SYSTEM_ALERT_WINDOW`                                  | [Prohibited][prohibited]: the upload fails                                                                                                                                             |
| No `WAKE_LOCK`, which the video player would bring        | [Asked about in the review][review]. The player checks for it and plays without it                                                                                                     |
| `gwpAsanMode="never"`                                     | [GWP-ASan][asan]: Android 14 turns it on in about 1% of starts. It crashed the app in CI while it read the stack of Hermes. The phone has the same Hermes and does not turn it off yet |
| No microphone, recording, notifications, storage, wake-up | [Asked about in the review][review], and of no use here                                                                                                                                |

- **Left out:** widgets, the watch, notifications, background work and `haus-audio`. The app sends
  no voice yet, so a headset would be asked for a microphone that does nothing. It may come back
  together with an intercom that carries voice.
- `VIBRATE` stays. The haptics of the app call the system, which ends an app that may not.
- **Resizing** does not start the app anew. Neither does a controller that is picked up.
- **Back:** B and Y on the controllers are the Back of Android. [Hands and eyes have none][input],
  so a wide window also shows one (`backButton` in `ClientPlatformPort`). Narrow windows always did.
- **Hover:** Horizon OS sends it for controllers, hands and a mouse. React Native drops it unless
  `dispatchPointerEvents` is set, which the plugin does. With _Look and Pinch_ the system draws the
  hover itself and the app is told nothing, so nothing may appear only on hover.
- **Targets:** Meta asks for [48 dp][design]. KGX gives 44.

Hover and 48 dp need a change in `@kgx/renderer-mobile`, which is on the branch `feat/headsets` of
KGX. **Until Haus takes a version that has it, no hover is drawn on a Quest and targets are 44 dp.**

We do not use `expo-horizon-core`. It adds two flavours to the Android project, also to that of the
phone, while everything it would do here is the plugin above.

## Apple Vision Pro

visionOS runs an app that was built for the iPad [without a target of its own][compatible]. That is
the way, because the other one does not exist for this repository:

- React Native for visionOS is a fork, `@callstack/react-native-visionos`. Its newest version is
  0.79.6 of August 2025. Haus is on 0.88 and Expo 58.
- An app has one React Native. Ours is the fork for TVs, which phones, tablets and TVs share.
  Another fork would mean a second app with its own versions of every native library.

What this gives up: glass behind the window, [ornaments][ornament], volumes and spaces are only
there for an app that was built for visionOS. What it keeps:

- **Hover** is drawn by the system where somebody looks, and the app does not learn where. React
  Native asks for it on views with `cursor: 'pointer'`, which KGX sets on its buttons. A thing that
  can be pressed and has no such cursor does not light up.
- Haptics, widgets and the watch are asked for and may be missing. The app already copes with that.
- The app is offered in the App Store for Vision Pro unless the owner turns that off there, once the
  current agreement of Apple is signed.

It is worth looking again when a fork for visionOS has the version of React Native that Expo has, or
when React Native has visionOS itself.

## What CI shows, and what it cannot

`.github/workflows/mobile.yml` builds the Quest app and reads its manifest. It starts it on an
emulator with Android 14 without Google Play, in windows of the sizes that Horizon OS allows, and
presses both ways back. It starts the app of the iPad on a simulator of Apple Vision Pro and looks
whether it stays up.

**The job for Apple Vision Pro has not run yet.** It waits for the build of the iPad app, and on
2026-12-23 GitHub had no Mac for either: "The job was not acquired by Runner of type hosted even
after multiple attempts". Until it has run once, that the app starts on visionOS is an assumption.

An emulator is not Horizon OS. Still open, for a person with a headset:

- the panel, its first size and resizing by hand; the ray, hands, _Look and Pinch_ and the keyboard;
- how text and glass look from two metres away, and how warm the headset gets;
- finding the hub on the network, signing in, and cameras;
- on Vision Pro: hover on every kind of control, and what is missing there.

[release]: https://developers.meta.com/vr/resources/publish-mobile-manifest/
[manifest]: https://developers.meta.com/vr/documentation/native/android/mobile-native-manifest/
[panels]: https://developers.meta.com/vr/documentation/android-apps/features-overview#window-sizes
[port]: https://developers.meta.com/vr/documentation/android-apps/port-an-existing-app
[prohibited]: https://developers.meta.com/vr/resources/permissions-prohibited/
[review]: https://developers.meta.com/vr/resources/permissions-review-required/
[asan]: https://developer.android.com/ndk/guides/gwp-asan
[input]: https://developers.meta.com/vr/documentation/android-apps/features-overview
[design]: https://developers.meta.com/vr/documentation/android-apps/design-requirements
[compatible]: https://developer.apple.com/documentation/visionos/making-your-app-compatible-with-visionos
[ornament]: https://developer.apple.com/documentation/SwiftUI/View/ornament(visibility:attachmentAnchor:contentAlignment:ornament:)

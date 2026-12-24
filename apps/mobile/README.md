# Haus Mobile

Haus Mobile (`@haus/mobile`) is the client for iOS, Android, Apple TV, Android TV and Meta Quest in the Haus workspace. It uses Expo Router and shares domain, optimistic state, and presentation logic from `@haus/core`, `@haus/state`, and `@haus/ui`, keeping React Native dependencies separate from the Electron desktop app.

Run from the repository root:

```sh
pnpm mobile
pnpm mobile:ios
pnpm mobile:android
```

## Architecture & sessions

- **Hub-first discovery:** Local discovery scans for Haus Hubs (`_haus._tcp`) by default, with manual address fallback and an explicit opt-in path for importing or connecting to an external Home Assistant instance.
- **Shared domain model:** Devices, rooms, light grouping, service-device filtering, and state formatting reuse `@haus/core` and `@haus/state`.
- **Secure offline caching:** Hub sessions, pairing grants, and cache keys live in platform secure storage; encrypted, session-scoped MMKV retains the last home layout offline without replacing it with demo data while loading. Native MMKV requires a development build. In Expo Go, or a development build made before Nitro was added, the app still opens with one warning, but keeps haptic settings and the home cache only until it closes and cannot scan the local network.
- **Workspace resolution:** Metro uses Expo's automatic workspace configuration with a resolver for relative NodeNext `.js` imports inside the shared TypeScript source packages.

Rebuild the development client after adding or updating a native package; reloading Metro does not add native code. Build and run a native development client with `pnpm mobile:run:ios` or `pnpm mobile:run:android` (Expo Continuous Native Generation).

Local iOS builds need Xcode. Local Android builds need JDK 17 or newer and the Android SDK. Without them, use an EAS cloud build, which needs an Expo account and an `eas.json` development profile (not configured yet).

## Apple TV and Android TV

The same project builds an app for a TV when `EXPO_TV=1` is set. React Native comes from `react-native-tvos`, which is React Native itself with the focus and the remote of a TV, so the phone app is built from it as well.

```sh
pnpm --filter @haus/mobile tv prebuild --clean
pnpm --filter @haus/mobile tv run:android   # or run:ios for an Apple TV
```

- `name.tv.ts` stands for `name.ts` in that build, and `name.ios.tv.ts` for both on an Apple TV. A TV starts in `src/entry/index.tv.tsx` and contains neither Expo Router nor the audio of a phone.
- `app.config.ts` takes the microphone and the recording of the screen away and adds the icons.
- An Apple TV does not search the network yet, because the Bonjour library has no build for tvOS. The address of the hub is entered there.
- Run `prebuild --clean` again without `EXPO_TV` before the next build for a phone.

## Headsets

`EXPO_QUEST=1` builds the app for Meta Quest: the pages of the phone and the tablet in a panel that a person can resize. Apple Vision Pro runs the app of the iPad, and needs no build of its own. Why, and what has been tried, is in [headsets.md](../../docs/architecture/clients/headsets.md).

```sh
pnpm --filter @haus/mobile quest prebuild --platform android --clean
pnpm --filter @haus/mobile quest run:android
```

- `name.quest.ts` stands for `name.ts` in that build.
- `plugins/horizon.js` writes what Horizon OS needs into the Android project, and leaves out the modules that need Google Play.
- Run `prebuild --clean` again without `EXPO_QUEST` before the next build for a phone.

## Checks on emulators

`e2e/` starts the finished apps on emulators and simulators and walks the demo home. `.github/workflows/mobile.yml` does that for phones, TVs, a panel of the size of Horizon OS and a simulator of Apple Vision Pro.

# Haus Mobile

Haus Mobile (`@haus/mobile`) is the client for iOS, Android, Apple TV and Android TV in the Haus workspace. It uses Expo Router and shares domain, optimistic state, and presentation logic from `@haus/core`, `@haus/state`, and `@haus/ui`, keeping React Native dependencies separate from the Electron desktop app.

Run from the repository root:

```sh
pnpm mobile
pnpm mobile:ios
pnpm mobile:android
```

## Architecture & sessions

- **Hub-first discovery:** Local discovery scans for Haus Hubs (`_haus._tcp`) by default, with manual address fallback and an explicit opt-in path for importing or connecting to an external Home Assistant instance.
- **Shared domain model:** Devices, rooms, light grouping, service-device filtering, and state formatting reuse `@haus/core` and `@haus/state`.
- **Secure offline caching:** Hub sessions, pairing grants, and cache keys live in platform secure storage; encrypted, session-scoped MMKV retains the last home layout offline without replacing it with demo data while loading. Native MMKV requires a development build rather than Expo Go.
- **Workspace resolution:** Metro uses Expo's automatic workspace configuration with a resolver for relative NodeNext `.js` imports inside the shared TypeScript source packages.

Build and run a native development client with `pnpm mobile:run:ios` or `pnpm mobile:run:android` (Expo Continuous Native Generation).

## Apple TV and Android TV

The same project builds an app for a TV when `EXPO_TV=1` is set. React Native comes from `react-native-tvos`, which is React Native itself with the focus and the remote of a TV, so the phone app is built from it as well.

```sh
EXPO_TV=1 pnpm --filter @haus/mobile exec expo prebuild --clean
EXPO_TV=1 pnpm --filter @haus/mobile exec expo run:android   # or run:ios for an Apple TV
```

- `name.tv.ts` stands for `name.ts` in that build, and `name.ios.tv.ts` for both on an Apple TV. A TV starts in `src/entry/index.tv.tsx` and contains neither Expo Router nor the audio of a phone.
- `app.config.ts` takes the microphone and the recording of the screen away and adds the icons.
- An Apple TV does not search the network yet, because the Bonjour library has no build for tvOS. The address of the hub is entered there.
- Run `prebuild --clean` again without `EXPO_TV` before the next build for a phone.

`e2e/` starts the finished apps on emulators and simulators and walks the demo home. `.github/workflows/mobile.yml` does that for phones and TVs.

<!-- SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. -->

# Haus on a watch

| Folder                            | What it is                                                             |
| --------------------------------- | ---------------------------------------------------------------------- |
| `vectors`                         | What a watch does, as data. Made by `packages/core/test/wrist`         |
| `apple`                           | `HausWrist`: the messages and the model in Swift, with Foundation only |
| `wear/core`                       | The same in Kotlin, with a JDK only                                    |
| `wear/app`                        | The app for Wear OS, with its tile and its complication                |
| `../mobile/targets/HausWatch`     | The app for Apple Watch. It is built with the app of the phone         |
| `../mobile/targets/HausWatchFace` | Its complication                                                       |

```sh
swift test --package-path apps/watch/apple          # a Mac or Linux with Swift 5.9 or newer
gradle -p apps/watch/wear :core:test                # JDK 17 or newer, Gradle 9.3
pnpm install && gradle -p apps/watch/wear :app:assembleDebug     # with the Android SDK
CI=1 pnpm --filter @haus/mobile exec expo prebuild --platform ios --clean    # then the scheme HausWatch
```

The Wear OS app has to be signed with the key of the phone's app, or the two do not find each other.

How it works is in [docs/architecture/watch.md](../../docs/architecture/watch.md).

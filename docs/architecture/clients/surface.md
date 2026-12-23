<!-- SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. -->

# Widgets, shortcuts and notifications of a phone

What a phone shows of the home while the app is closed. `PhoneSurface` in
`packages/client/src/surface` decides what that is, from the same picture that a watch gets
([watch.md](../watch.md)). `apps/mobile/modules/haus-surface` hands it to the system.

| Part          | iOS                                        | Android                                |
| ------------- | ------------------------------------------ | -------------------------------------- |
| Widgets       | `apps/mobile/targets/HausWidget`           | `HomeWidget` in the module             |
| Shortcuts     | Quick actions of the icon                  | Dynamic shortcuts                      |
| Notifications | `expo-notifications`, made on the phone    | The same, in a channel of their own    |
| Waking up     | `expo-background-task` (`BGTaskScheduler`) | `expo-background-task` (`WorkManager`) |

## Rules

- **Everything opens a page and nothing runs a command.** A widget lies on a screen that others may
  hold, and a tap in a pocket must not open a door.
- A widget is another program. It gets names and states of up to eight favorites and scenes, two
  numbers and a time. It never gets an address of the hub, a token or a person. The widgets of the
  lock screen show only the numbers.
- A widget says when the phone heard what it shows. After an hour it says no number any more.
- After signing out, or when the hub ends the session, the widget and the shortcuts are empty.
- Notifications are for smoke, gas and water. They are off until the person wants them, and the phone
  asks for its permission then. One danger is told once, and is taken away when it is over or was
  seen in the app.
- A TV has none of this. It stands in a room with others.

## What it cannot do

Nothing is sent to the phone from outside: there is no push service, and Haus needs no cloud. The
system wakes the app when it likes to, at most every fifteen minutes and often much later, and the
phone looks at the home once. It has to be on a network from which it reaches the hub. The settings
page says so next to the switch.

On iOS the session is in the keychain as `WHEN_UNLOCKED_THIS_DEVICE_ONLY`. While the phone is locked
the app cannot read it, so it looks at the home only when the phone is in use. Reading it on a
locked phone would need `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`, which protects the session less.

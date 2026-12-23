<!-- SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. -->

# Watches

A watch shows a few things of the home and does what a tap and a turn of the crown can do. It runs
no JavaScript, so its apps are in Swift and Kotlin. What they show and do is still decided in one
place, by the code that the other clients use.

```
 packages/ha/view        packages/core/src/wrist                     on the wrist
┌──────────────────┐    ┌──────────────────────┐              ┌────────────────────────┐
│ simpleControls   │ →  │ WristSource          │ → a glance → │ HausWrist (Swift)      │
│ wristGlance      │    │ WristDesk            │ ← an order ← │ :core (Kotlin)         │
└──────────────────┘    └──────────────────────┘              └────────────────────────┘
        runs on the phone, or on the hub                        both pass apps/watch/vectors
```

## What goes over the air

`packages/core/src/wrist/contract.ts` has all of it.

- **A glance** is a small picture: favorites, scenes, rooms, alerts, and for each tile what a tap
  does and what the crown turns. Capabilities, rights and units are already worked in. It has at
  most 64 tiles and 48 KB, because WatchConnectivity takes 64 KB and the Data Layer 100 KB. It
  holds no address of the hub, no token and no name of a person.
- **An order** is one tap. It says how things are to be afterwards (`want: "on"`) and not "switch
  it over", so a lamp that somebody else has just switched on stays on.
- **A receipt** says what became of it: `accepted` by the hub, `confirmed`, `refused` with a reason,
  or `uncertain`.

## One tap, one action

- The watch sends an order once and by one way, the one that its picture came by. It never sends it
  again, also not over the other way.
- When the answer is lost, it asks `about` the order when it is back. A desk that never saw it says
  `uncertain`, and a person decides.
- The desk remembers the last 64 orders. The same one again gets the same receipt.
- An order carries how long the watch still waits, ten seconds at most. One that comes later is
  refused. Without a way the watch refuses at once and keeps nothing for later.
- A lock that opens, a garage, a door and a gate carry `ask`. The watch asks on the wrist, and the
  desk refuses an order without that yes. They are never on the Wear OS tile.

## Two ways to the home

| Way             | How                                                                     | When                                                        |
| --------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| Through a phone | `apps/mobile/modules/haus-wrist` and `WristPhone` in `@haus/client`     | The phone is near. Works with every home, also Nano and HA  |
| By itself       | `GET /api/wrist`, `POST /api/wrist/orders`, `GET /api/wrist/orders/:id` | The person let the watch in, and the hub is not in firmware |

The home page of the watch says which way it takes.

To go by itself, a watch gets its **own session**. In the settings of the phone a person presses
_Use without this phone_. The phone asks the hub for a grant in the name of the watch, as a member
(or a guest, if the person is one) and never as an administrator, and hands over the grant, which
works once. A person who does not run the home types the code that those who do see in Haus. The
watch is then a device of the home that can be removed alone. Its session is in its own keychain or
keystore and in no backup.

A hub in firmware talks over a channel that the phone has pinned, and has no routes for this. A
watch reaches it through the phone.

On iOS the system starts the app of the phone for a question of the watch. On Android it does not:
if Haus does not run there, the phone says `asleep`, and the watch goes by itself or shows what it
remembers and how old that is.

## Watch faces, tiles and widgets

A watch face is seen by everybody around. The complications get a number of lights, a number of
alerts and a time. After an hour the number is shown as unknown. On Apple Watch they are another
program that cannot read the keychain of the app.

The tile of Wear OS has up to four favorites and scenes. The system may say the same tap again when
it redraws a tile, so each drawing has a stamp that works once.

## Changing something

1. Change `packages/core/src/wrist` and its scenarios.
2. `WRITE_VECTORS=1 pnpm vitest run packages/core/test/wrist` writes `apps/watch/vectors`.
3. Change `apps/watch/apple/Sources/HausWrist` and `apps/watch/wear/core` until they pass:
   `swift test --package-path apps/watch/apple` and `gradle -p apps/watch/wear :core:test`.

A field may be added: older apps skip what they do not know. A field that changes its meaning needs
a new `WRIST_SCHEMA`, and an app that does not know it keeps its last picture.

The controls on the wrist are those of KGX, from `@kgx/watch`.

## What is not known yet

Nothing here has run on a watch or in a simulator. The journey E09 in
`apps/hub/test/integration/wrist.test.ts` runs the phone's client and a real hub against the model
that the vectors are made of. Battery, the crown, the radio and the look have to be checked on real
watches.

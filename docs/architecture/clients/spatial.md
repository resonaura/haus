<!-- SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. -->

# Spatial scenes

A design for later. Nothing here is built, and no package is made for it before the first step is
chosen. What runs today is in [headsets.md](headsets.md).

## What a person gets

1. **Windows beside the window.** A camera, a room or a remote stays open next to the app.
2. **The home as a model.** A small home on the table with its rooms. A lamp that is on shines there,
   and a tap on it is the tap of a tile.
3. **Controls where the devices are.** The switch of a lamp hangs beside the lamp. The person puts it
   there once.

The first needs no knowledge of the room. The second needs a table at most. Only the third has to
remember a real place, so it comes last.

## One contract, several stages

What a scene shows is decided in one place, as with [watches](../watch.md) and
[widgets](surface.md). A stage only draws it and says what was touched.

```
 packages/ha/view       packages/core/src/scene       a stage
┌────────────────┐    ┌───────────────────────┐    ┌───────────────────────────┐
│ simpleControls │ →  │ SceneSource           │ →  │ draws, hit-tests, listens │
└────────────────┘    │ SceneDesk             │ ←  │ an order: node + intent   │
                      └───────────────────────┘    └───────────────────────────┘
```

- **A scene** is a tree of nodes with stable ids: a room, a device, a panel. A node has a place in
  metres in its parent and what it shows. Capabilities and rights are worked in already.
- **An order** says how things are to be afterwards, has an id and is sent once, as on the wrist. A
  lock, a garage, a door and a gate ask first. **Looking at a thing is never an order**, and neither
  is a hand that passes through it.
- **A place** in the real room is only an id in the contract: _the lamp is at anchor 7_. What anchor
  7 is, the stage knows and nobody else.

The shape of the rooms has to come from somewhere. The first model has plain boxes, one for each
room, that a person arranges. A plan that is drawn or imported comes later. A scan of the headset is
not needed for either.

## What KGX needs

| Need                     | Today                                                    | To add                                                             |
| ------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------ |
| A place and a depth      | The IR has boxes on a flat page                          | A scene node: place, turn, size in metres, panels as leaves        |
| Pointing from afar       | `touch`, `pointer`, `remote` … in `InputMethod`          | A ray and a pinch, a target by angle and not by dp                 |
| Hover that nobody learns | States that the app draws                                | A hover that is declared, and drawn by the system                  |
| A panel in a scene       | `@kgx/renderer-dom`, `-mobile` and the engine own a page | The engine draws into a texture and takes hits as `u, v`           |
| Two eyes, 72–120 Hz      | One view at the pace of the screen                       | Two views at the pace of the headset; panels drawn when needed     |
| Glass                    | Blurs what KGX has drawn                                 | A glass of the system, as the picture of the room is not the app's |

A ray, a declared hover and targets by angle also help the flat windows, so they come first.

## WebXR or native

|                        | WebXR                                                | Native                                                           |
| ---------------------- | ---------------------------------------------------- | ---------------------------------------------------------------- |
| Quest                  | Passthrough, planes, [8 lasting anchors][mr]         | [Windows beside the app][layout], Spatial SDK, no such limit     |
| Vision Pro             | `immersive-vr` with hands. **No `immersive-ar`** ¹   | Volumes and [spaces][arkit], world anchors that the system keeps |
| Beside other apps      | No. A session takes the whole view                   | Yes: windows and volumes                                         |
| What we have for it    | `three` and the scenes of `packages/ui/.../stage-3d` | Nothing                                                          |
| How it reaches the hub | Needs HTTPS that the headset trusts                  | As the phone does, with a pinned channel                         |

¹ Known from developers in Apple's forum, not from its documentation. To be tried on a device.

**Recommendation:**

1. **Windows beside the window on Quest**, with the Layout SDK of Meta. It has bindings for React
   Native, falls back to the flat page elsewhere, and needs no scan. Before that: check its licence
   against GPL-3.0, and that it works with our React Native.
2. **The model of the home in WebXR**, served by the hub, since `three` is here already. It shows
   whether anybody wants it before native code is written. On Vision Pro it is a closed space.
3. **Controls at devices, native**, and only if the model is used. WebXR has eight anchors on Quest
   and no passthrough on Vision Pro, so it cannot carry this. On visionOS it is a small app in Swift
   that gets a scene from the contract, as the watch does, and not React Native.

Step 2 needs an answer to HTTPS on a local network first. WebXR runs in a secure context only, and a
person must not be taught to click a warning away.

## Privacy

Where the walls, the bed and the people of a home are is worth more to a stranger than which lamp is
on. The rules:

- **The room stays on the headset.** No mesh, plane, picture, position of a head or a hand and no
  gaze goes to the hub, into a log, a report of a crash or a backup.
- **The hub learns nothing about places**, not even that there is an anchor. Which device belongs to
  which anchor is kept on the headset, and goes when the person signs out or leaves the home.
- **Gaze is never read.** The hover is drawn by the system. The Quest app does not ask for
  eye tracking, and Meta [refuses a _Look and Pinch_ app that does][create].
- **The least that works.** World anchors on visionOS need [no permission, sensing the world
  does][arkit], and ARKit only gives data in a Full Space. The model on a table needs neither.
- A question of the system comes when the person puts the first control into the room, never at the
  start. After a no, the flat window can do everything.
- **Others are in the room.** A guest who wears the headset sees what a guest may. A picture of a
  camera hangs in the room only while the person who opened it wears the headset.
- Meta counts all of this as [Device User Data][data]. Sharing one place between two headsets is out until
  somebody asks for it, and this page says who then gets to see the room.

## Before anything is built

- Try the flat window on both headsets. If text and targets do not work there, nothing here will.
- Ask people who own a headset whether they would open Haus on it, and for what.
- Decide who tests. An emulator shows neither comfort nor anchors: `HIL_REQUIRED` for every step.

[mr]: https://developers.meta.com/vr/documentation/web/webxr-mixed-reality/
[layout]: https://developers.meta.com/vr/documentation/android-apps/meta-vr-layout-sdk/
[arkit]: https://developer.apple.com/documentation/visionos/setting-up-access-to-arkit-data
[create]: https://developers.meta.com/vr/documentation/android-apps/create-app#eye-tracking-permissions
[data]: https://developers.meta.com/vr/policy/data-use/

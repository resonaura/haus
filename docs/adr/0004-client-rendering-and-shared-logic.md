# ADR 0004: Rendering and Shared Logic of the Clients

- **Status:** Accepted for phones, tablets, desktop and web. Proposed for TV and watches until each
  has run on its target.
- **Context:**
  - The home has to be controlled from phones, tablets, TVs, watches, desktops and browsers. The
    desktop had all of it, the phone a small part, and each had its own way of talking to the hub.
  - KazumiGX (KGX) draws one tree of components in a browser, with React Native and with its own
    engine. A renderer of it is not a design system of its own.

## Decision

1. **One engine of a home.** `HubHome` (`@haus/host/hub/home`) knows the hub, `HomeController`
   (`@haus/client/session`) knows what a person sees and may do. Sockets, credentials, storage and
   pinning come from the platform as ports. A view holds no rule of the home.
2. **One set of pages.** `ClientHomeWorkspace` is the client on phones, tablets, desktop and web. It
   follows the room it has and the way it is touched, not the name of the platform. A TV and a
   watch get views of their own over the same engine.
3. **Capabilities decide.** What a hub cannot serve is not there, by its manifest and never by its
   model. Without a manifest everything is shown, as for Home Assistant.
4. **Storage.** MMKV with a key from the secure store on phones, IndexedDB in a browser, the state
   directory on a desktop. Names carry home, hub and session. No database was added: the largest
   record is the snapshot of a home, and history is read from the hub.
5. **Commands** are told apart as sent, accepted, confirmed, refused, uncertain and timed out. One
   that cannot be sent now is refused. Nothing waits to be sent later.

## Renderer for each target

| Target                | Decision                                              | Evidence                                                                                                                                               | Set aside                                                                                                    |
| --------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| iOS, iPadOS, Android  | Expo with the React Native renderer of KGX            | All pages run on it over React Native Web; `pnpm parity` of KGX compares every component. Metro bundles for both systems                               | KGX Native in a view: text input, focus and accessibility would have to be bridged for no gain that was seen |
| tvOS, Android TV      | `react-native-tvos` with the same renderer, own views | The fork has the version in use and Expo has a plugin for it. Bundles and native projects are made from the phone's project, with another first screen | SwiftUI and Compose for TV: two more sets of components for the same views                                   |
| watchOS               | SwiftUI over a small client of the hub                | No supported JavaScript runtime with React Native there                                                                                                | A surface of the engine: no accessibility, and a battery to pay for each frame                               |
| Wear OS               | Compose for Wear OS over the same small client        | React Native starts there, but has no rotary input, Tiles or ambient mode                                                                              | React Native, for the reasons on the left                                                                    |
| macOS, Windows, Linux | KGX Native, and Electron where it is shipped today    | Unchanged                                                                                                                                              |                                                                                                              |
| Browser               | DOM renderer                                          | Unchanged                                                                                                                                              | The engine as WebAssembly: 21 MB to load and no accessibility tree for the browser                           |

Launch time, memory, frame times and battery are not measured on any phone, TV or watch yet. The
rows for them stand on what the platforms offer and may change with the first measurement.

## Consequences

- A page is written once and has to hold at 320 pixels with a finger and at 1440 with a mouse.
- KGX is released before HAUS when HAUS needs something new of it.
- A second small client, for the watches, has to speak the contracts of the hub. Its vectors come
  from the TypeScript reducers, so that both agree.

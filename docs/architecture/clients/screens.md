<!-- SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. -->

# Screens that run web apps: LG, Samsung and Xbox

The TV view of `packages/client/src/tv` in the browser of a TV or a console. The code is in
`apps/web/src/screen`, and `pnpm --filter @haus/web build` makes it beside the usual web app, at
`dist/tv`. The hub serves it as `/tv/index.html`, with the files it serves anyway.

**State: `HIL_REQUIRED`.** It runs in Chromium 85 and in the Chromium of today, in CI. It has never
been on a TV or a console.

## How it reaches the hub

```
 on the TV                                    on the hub
┌───────────────────────────┐  opens         ┌──────────────────────────────┐
│ package: index.html       │ ─────────────→ │ /tv/index.html, same build   │
│ knows one address         │ ←───────────── │ pairing and session of the   │
│ asks before it closes     │  Back          │ web app, with its cookie     │
└───────────────────────────┘                └──────────────────────────────┘
```

A package cannot hold the home itself. The hub lets a browser in with an `HttpOnly` cookie of its
own origin, and LG keeps no cookies for pages of a package ([engine]). The live channel wants the
same cookie. So the package is what LG calls a hosted web app ([types]): a page that finds the hub
and opens the hub's page. It asks `/health` first, because a TV shows an error of its browser when
nobody answers.

- **Coming in** is the pairing that browsers have. A phone that is in the home shows the code, and
  it is entered with sixteen keys. The hub has no way to show a code on the TV instead.
- **Address.** A web app cannot search the network, so the address is typed once. The package keeps
  it, and nothing that lets anybody in.
- **Plain HTTP.** A TV shows no way to trust the hub's own certificate, so the usual way is
  `http://<hub>:4287`, inside the home network and as open as the web app is there. HTTPS works with
  a certificate that the TV already trusts. No page mixes the two: everything comes from one origin.
- **Local network.** Chrome asks before a page from outside reaches into the home network ([lna]).
  Here the page itself comes from the hub. Whether the browser of a console asks is not known.

## Which engines

TVs of 2014 to 2021 get a second build, which [older.md](older.md) describes. `/tv.html` opens the
right one for any TV.

| Year | LG ([engine])                | Samsung ([tizen])            |
| ---- | ---------------------------- | ---------------------------- |
| 2026 | webOS 26, Chromium 132       | Tizen 10, 130                |
| 2025 | webOS 25, 120                | Tizen 9, 120                 |
| 2024 | webOS 24, 108                | Tizen 8, 108                 |
| 2023 | webOS 23, 94                 | Tizen 7, 94                  |
| 2022 | webOS 22, 87                 | Tizen 6.5, **85**            |
| 2021 | webOS 6, 79: the other build | Tizen 6, 76: the other build |

**Chromium 85 is the oldest of this build.** The TV view is laid out with `gap` in flexible boxes, which came with
Chromium 84. On TVs of 2021 everything would stick together. `screen.config.ts` builds for `chrome85`, and `polyfill.ts` adds the functions and the CSS
`inset` that it lacks. KGX resets the browser's own looks with `:where()`, which is of Chromium 88,
so `scripts/screen/css.ts` writes those rules the older way for this build. CI walks the page in that
very engine and fails when a button looks as the browser made it.

## Buttons

`input/keys.ts` has the codes. Everything becomes the arrows, Enter and Escape that the focus of KGX
knows.

|         | Back                      | On the first page                                          |
| ------- | ------------------------- | ---------------------------------------------------------- |
| LG      | 461 ([back])              | The package asks, then `window.close()`                    |
| Samsung | 10009 ([keys])            | The package asks, as Samsung wants ([exit]), then `exit()` |
| Xbox    | B, or 196 as a key ([vk]) | Nothing. The console's own buttons leave the browser       |

- LG sends 461 only with `disableBackHistoryAPI`. Samsung's functions exist only for pages of the
  package, so the hub's page goes back to the package to close the app.
- Volume, channels and the long press of Back stay with the TV.
- A controller is read with the Gamepad API, and only with the standard mapping. On LG the TV turns
  controllers into keys by itself.
- The outer 5% of the picture stays empty, which KGX does.
- An app that comes back after half a minute asks for the session and the home again. Video stops
  while it is away.

## Xbox

The way is Microsoft Edge on the console, at `http://<hub>:4287/tv/index.html`. A packaged app would
be a UWP app around WebView2, a second program to build only to show the same page. Trying one needs a
developer account ([devmode]). In Edge the controller moves a pointer until the page gets it as a
controller; how a person switches that on today is to be tried on a console.

## PlayStation 5

Not a target. Sony said that it does not intend to put a web browser on it ([ps5]), and the one
inside the system is not offered to people. Apps are made with tools that Sony gives to partners it
has accepted, and its page for them speaks of games, tools and schools ([partners]). There is no
open way to install a web app.

## Limits

- **Pairing again.** The hub ends a browser's session after two hours without use, and the cookie
  may go when the app closes. After a night the TV asks for a code. A longer session for a TV
  has to be a decision of the hub, and this did not change its protocols.
- **Not signed.** `screen:pack` makes folders. An `.ipk` or `.wgt` needs the tools of the makers, and
  Samsung wants a certificate also for trying it.
- A Samsung store may refuse an app whose pages come from elsewhere. That was not asked.

## Checks

`pnpm --filter @haus/web screen:pack` puts the packages together, checks both manifests and holds the
budget: 3 MB of script, or 900 kB compressed. The hub sends it uncompressed today.
`screen:walk <browser>` uses the page with arrows at 1920×1080 and with a controller at 1920×880,
because Edge keeps a part of the screen, and allows 32 MB of script memory.
`.github/workflows/screens.yml` runs both.

To be tried on real things: typing the address and the code, Back and closing, a resumed app, live
cameras, reading distance, and speed on the cheapest TV of 2022.

[engine]: https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine
[types]: https://webostv.developer.lge.com/develop/getting-started/web-app-types
[back]: https://webostv.developer.lge.com/develop/guides/back-button
[tizen]: https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html
[keys]: https://developer.samsung.com/smarttv/develop/guides/user-interaction/remote-control.html
[exit]: https://developer.samsung.com/smarttv/develop/guides/fundamentals/terminating-applications.html
[vk]: https://learn.microsoft.com/en-us/uwp/api/windows.system.virtualkey
[devmode]: https://learn.microsoft.com/en-us/previous-versions/windows/uwp/xbox-apps/devkit-activation
[lna]: https://developer.chrome.com/blog/local-network-access
[ps5]: https://www.techradar.com/news/the-ps5-doesnt-have-a-web-browser-like-the-ps4-heres-why
[partners]: https://partners.playstation.net/

<!-- SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. -->

# TVs of 2014 to 2021

The TV view of [screens.md](screens.md) once more, in a second build for older browsers. It is in
`apps/web/src/screen/old` and `screen.old.config.ts`, and the hub serves it as `/tv-old/index.html`.
The build for new TVs is not touched by it. `/tv.html` is one short address for every TV: it asks
the browser what it can do and opens the right one.

**State: `HIL_REQUIRED`.** It runs in the browsers below, in CI. It has never been on a TV.

TVs of 2011 to 2013 (NetCast, Orsay) were dropped by a decision of the owner.

## Which engines

| Year | LG ([engine])              | Samsung ([tizen])     | What stands for it in CI          |
| ---- | -------------------------- | --------------------- | --------------------------------- |
| 2021 | webOS 6, Chromium 79       | Tizen 6, 76           | Chromium 79 and 76                |
| 2020 | webOS 5, 68                | Tizen 5.5, 69         | Chromium 68 and 69                |
| 2019 | webOS 4.5, 53              | Tizen 5, 63           | Chromium 53 and 63                |
| 2018 | webOS 4, 53                | Tizen 4, 56           | Chromium 53 and 56                |
| 2017 | webOS 3.5, 38              | Tizen 3, 47           | Chromium 38 and 47                |
| 2016 | webOS 3, 38                | Tizen 2.4, WebKit 538 | Chromium 38, PhantomJS 2.1        |
| 2015 | webOS 2, WebKit 538        | Tizen 2.3, WebKit 538 | PhantomJS 2.1                     |
| 2015 | the browser of webOS 2, 34 |                       | Chromium 34                       |
| 2014 | webOS 1, WebKit 537.41     | not Tizen             | nothing: PhantomJS is the nearest |
| 2014 | the browser of webOS 1, 26 |                       | Chromium 26                       |

In each of these engines the same walks pass, with arrow keys alone: from the package to the hub and up
to its door, a wrong code, back out of the app, a hub that is off, and every page of the demo home with
a held button, a lamp and a door that asks. They also check that the page is dark, that nothing runs
out of its button and that nothing is off its place.

**The oldest year is 2014 for LG and 2015 for Samsung.** For LG's apps of 2014 this is a conclusion and
no proof. Their WebKit 537.41 is a little older than the 538 that passes, and no browser for computers
with it can be had. Chromium 26 draws with
an older member of the same family and passes, but it runs scripts with another engine.

PhantomJS needs two helps that no TV needs. Qt has no key with a TV's number for Back, so the page gets
that event from the test, and pages of a file may use the network only by a setting.

These are browsers for computers with the engine of that year. A TV has its maker's own version of
it, a slower computer, less memory and its own video, so a pass says that the page can work there and
not that it does.

## Only the browser draws

An app of ours has no other way to draw on these TVs.

- **LG.** The app types are all web apps ([types]). Native code needs a contract, and LG answered a
  developer in 2023 that it cannot support it "even when the deal proceeds" ([ndk]).
- **Samsung.** Native apps for everybody are .NET apps, and only from Tizen 4, the TVs of 2018
  ([general]). On those of 2015 to 2017 there is the web alone.
- **WebGL** is there on both, from the first year ([chart], [general]). It is not used. All text,
  focus and layout would have to be drawn by hand, and it is no sure gain: a developer with webOS 6
  saw a WebGL app take over 95% of the processor and be restarted for its memory ([webgl]).

## The look

The view has solid surfaces and no glass on every TV, so little has to go. An engine without CSS
grids is older than March 2017. It gets the same picture without soft shadows and without gliding.
The ring of the focus, the larger card and the round corners stay. The engine is asked and not the
year, so Chromium 63 and later keep all of it.

## What the build adds

- The syntax is ES5, and `core-js` brings the functions. `scripts/screen/age.ts` reads the result with
  a parser for ES5 and looks for selectors that an old engine drops with their rule.
- `style.ts` sets styles by the names the engine knows, with `-webkit-` where only that is there.
- `gap.ts` gives margins where flexible boxes have no `gap` (before Chromium 84). It also tells the
  parts of a button their room, which a button hid from them before Chromium 83.
- `button.ts` places the parts of a button where a button is no flexible box, or only half of one:
  before Chromium 38 and Safari 11.
- `sheet.ts` rewrites the style sheets that parts of the app bring while it runs. It uses the old words
  for flexible boxes, and the spare value of `var()`, which nothing before Chromium 49 reads. Without
  that, pages lose their dark background.
- `events.ts` names the keys, which had only numbers before Chromium 51, and tells a held key.
- `intl.ts` writes times and sorts names, in English, for a WebKit without `Intl`.

It is 3.6 MB, against 2.7 MB for new TVs, and 1 MB compressed. The limits are 4 MB and 1.2 MB.

## How such a TV reaches the hub

The hub did not change, and nothing of its security did.

- **Plain HTTP at home**, `http://<hub>:4287`, is the usual way, as for every browser there. Whoever
  is in the home network and can listen to it can take the session. That is so today for each client
  that uses this port, and an old TV adds no new way in.
- **HTTPS** needs TLS 1.2 at least. All webOS TVs have it, 1.3 only from webOS 5 ([tls]). The usual
  root of Let's Encrypt, ISRG Root X1, is on LG from webOS 5, so an older TV refuses such a
  certificate. Samsung says nothing about the years before 2018 that we found.
- **The live channel** is WebSocket 13 (RFC 6455), which all these engines have.
- **The cookie** works, because the page comes from the hub. The engines before 2017 do not know
  `SameSite` and send the cookie also when another page asks. The hub's own check of the origin
  still stands.
- **No updates.** The browser of such a TV has known holes that nobody closes. It should show the home
  and nothing else. An own, weaker role for TVs would limit what a stolen session can do; the hub has
  none today.

## The other way: a stronger machine draws

The hub or another computer could run the page and send the TV a video.

|                | The page on the TV | A picture from another machine                    |
| -------------- | ------------------ | ------------------------------------------------- |
| Looks          | This build         | The same on every TV, with every effect           |
| Work at home   | None               | One browser and one encoder for each TV           |
| Pressing a key | At once            | Waits for the video, which comes in pieces        |
| The hub        | As it is           | A new service that holds a session and takes keys |
| When it fails  | One TV             | All TVs that hang on it                           |

The page on the TV is the better way for a remote. The other one makes sense only for a wish that no
old browser can fulfil.

## Limits

- **Speed and memory are not known.** Script takes 10 to 21 MB in Chromium 47 to 79, and
  the older ones do not tell. Reading 3.6 MB of
  script may take several seconds on a TV of 2014.
- **Live cameras** depend on the video that a TV can play and were not tried in any old browser. LG
  lists `createObjectURL` as missing in all its versions up to 2019 ([chart]), so a way to show live
  pictures that needs it cannot work there.
- **Installing.** `screen:pack` makes `webos-old` and `tizen-old` beside the new ones. A store takes
  one package for each range of TVs, and both makers may refuse new apps for old models.
- What [screens.md](screens.md) says about pairing after a night goes for these TVs too.

[engine]: https://webostv.developer.lge.com/develop/specifications/web-api-and-web-engine
[types]: https://webostv.developer.lge.com/develop/getting-started/web-app-types
[tls]: https://webostv.developer.lge.com/develop/specifications/tls
[chart]: https://webostv.developer.lge.com/assets/web-api/Supported_Standard_Web_APIs_2019.pdf
[ndk]: https://forum.webostv.developer.lge.com/t/native-language-c-c-support-issues/3365
[webgl]: https://forum.webostv.developer.lge.com/t/webgl-wasm-three-js/10923
[tizen]: https://developer.samsung.com/smarttv/develop/specifications/web-engine-specifications.html
[general]: https://developer.samsung.com/smarttv/develop/specifications/general-specifications.html

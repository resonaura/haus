<!-- SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. -->

# Clients that help a hub

A hub in a container or on another segment does not hear the announcements of devices. A phone in the same room does. A client can take such small work off a hub when an administrator allows it for the hub and the person allows it on the device. Both are off at first. The hub works the same without it.

| Part                                                  | Where                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------ |
| Messages, limits, checks and the coordinator          | `packages/core/src/assist`                                         |
| The hub's side: routes, the kept decision, the asking | `apps/hub/src/assist`, `apps/hub/src/commissioning/lan/scanner.ts` |
| The client's side, for any platform                   | `packages/client/src/assist`                                       |
| What a phone and a tablet bring                       | `apps/mobile/src/platform/assist` (Bonjour, network, battery)      |
| The settings page                                     | `HelpersPanel` in `packages/ui/src/components/settings`            |

## How a piece of work goes

1. The client offers help with `POST /api/assist/offer`: the schema it speaks, its tasks, its network and its power. The answer is a grant for this client, this home and these tasks, for two minutes. The client renews it while the app is in front.
2. The hub has work, for example because somebody opened "Add device". It says so on the live channel with the topic `assist`, which carries nothing else.
3. One client claims the work with `POST /api/assist/jobs/claim`. It gets a lease of four seconds and a fence, a number that goes up each time the work changes hands. It renews the lease while it works.
4. The client sends its output with the fence. The hub checks it and takes it or not.

The hub waits 1.5 seconds for somebody to take the work, and never longer than the work's own time. Then it goes on alone. When a lease runs out or a client gives the work back, another client gets it, and what the first one sends later has an old fence and is not taken.

## The task `discovery.lan`

The hub asks for service types of its catalog. The client reports names, addresses and ports. This is a claim, so the hub

- takes only services that it asked for, at private addresses that are not its own, within limits on count, length and size, and builds every field anew;
- adds a device to the list as reported (`reportedBy`), and never changes a device that it has seen itself or that somebody has set up;
- does not pass a report to integrations, which would change the address of a device that they know;
- does not use a reported address to go on with a setup;
- asks the reported devices itself, at their own addresses. What they answer takes the place of the report. This also brings the text of the announcement, which the systems of phones do not pass on.

A client that sends anything else loses its grant and is not asked for ten minutes. A camera stays refused on a hub without cameras, because the same admission rules run on a report.

iOS lets an app look only for services that it declares. `apps/mobile/app.json` declares those of the catalog, and a test compares the two. A phone runs few searches at a time, so the hub asks first for what nobody has listened for yet.

## What it does not do

- It holds no credential of the hub, sends no command and runs no code from anywhere.
- It does nothing in the background. The grant ends when the app leaves the front.
- A hub in firmware has no routes for it. A client sees that and offers nothing. Nano needs `offer`, `claim`, `renew`, `release` and `output` as above, and one work slot.

## Measured

`HAUS_MEASURE=1 npx vitest run apps/hub/test/assist/cost.test.ts`, Linux x64, 2 cores, 2026-12-22, median of 8 rounds with 500 ms of listening. The hub and the helper share one process, so the helper's part counts against the hub.

| 24 devices                    | Found | Latency | CPU     |
| ----------------------------- | ----: | ------: | ------- |
| Hub alone, out of hearing     |     0 |  505 ms | 9.9 ms  |
| With a helper that hears them |    24 |  919 ms | 24.1 ms |
| Hub alone, within hearing     |    24 |  517 ms | 25.1 ms |

A helper finds what the hub cannot. It does not save work where the hub hears the devices itself. When a helper disappears halfway, the search ends within its own limit of 6.5 seconds, or goes on with another helper. The energy of a phone is not measured yet.

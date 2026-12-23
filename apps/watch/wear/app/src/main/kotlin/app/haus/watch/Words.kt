/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import app.haus.wrist.WristAge
import app.haus.wrist.WristGlance
import app.haus.wrist.WristRoute
import app.haus.wrist.WristTile
import app.haus.wrist.WristTileView
import app.haus.wrist.WristView
import dev.kazumigx.watch.WatchNote

/** What the model says in short names, for a person. */
internal val WristTileView.words: WatchNote?
  get() = when (note) {
    null -> null
    "sending" -> WatchNote.Working("Sending")
    "sent" -> WatchNote.Working("Sent")
    "done" -> WatchNote.Done("Done")
    "uncertain", "unknown" -> WatchNote.Trouble("No answer. Look at it before you try again.")
    "offline" -> WatchNote.Trouble("Not reachable now")
    "look_only" -> WatchNote.Trouble("You can only look")
    "changed", "other_home" -> WatchNote.Trouble("Changed. Try again.")
    "late" -> WatchNote.Trouble("Too late. Try again.")
    else -> WatchNote.Trouble("Did not work")
  }

internal val WristTile.drawable: Int
  get() = when (icon) {
    "light" -> R.drawable.light
    "plug" -> R.drawable.plug
    "climate" -> R.drawable.climate
    "cover" -> R.drawable.cover
    "lock" -> R.drawable.lock
    "fan" -> R.drawable.fan
    "media" -> R.drawable.media
    "sensor" -> R.drawable.sensor
    "scene" -> R.drawable.scene
    else -> R.drawable.other
  }

/** How old the picture is, or nothing while it is fresh. */
internal val WristView.ageWords: String?
  get() = when {
    age != WristAge.Old -> null
    minutes == 0 -> "Not live"
    minutes < 60 -> "$minutes min ago"
    minutes < 48 * 60 -> "${minutes / 60} h ago"
    else -> "${minutes / 1440} days ago"
  }

/** Which way the watch takes, so that a person knows what has to be near. */
internal val WristRoute.words: String
  get() = when (this) {
    WristRoute.Phone -> "Through your phone"
    WristRoute.Hub -> "Directly to the hub"
    WristRoute.None -> "Your phone and the hub cannot be reached"
  }

/** What is worth a button outside of the app: a tap does it, and it lets nobody in. */
internal fun WristGlance.quick(): List<WristTile> =
  if (!control) {
    emptyList()
  } else {
    (favorites + scenes).distinct().mapNotNull(::tile)
      .filter { it.live && it.press != null && it.press?.ask != true }
      .take(4)
  }

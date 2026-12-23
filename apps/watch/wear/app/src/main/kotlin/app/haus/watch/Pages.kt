/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.wear.compose.foundation.lazy.ScalingLazyListScope
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.navigation.SwipeDismissableNavHost
import androidx.wear.compose.navigation.composable
import androidx.wear.compose.navigation.rememberSwipeDismissableNavController
import app.haus.wrist.WristGlance
import app.haus.wrist.WristRoute
import app.haus.wrist.WristTile
import app.haus.wrist.WristView
import app.haus.wrist.spoken
import app.haus.wrist.turned
import app.haus.wrist.view
import dev.kazumigx.watch.WatchAge
import dev.kazumigx.watch.WatchAsk
import dev.kazumigx.watch.WatchDial
import dev.kazumigx.watch.WatchHeading
import dev.kazumigx.watch.WatchNote
import dev.kazumigx.watch.WatchPage
import dev.kazumigx.watch.WatchTile

/** What a list of tiles needs to know and to do. */
private class Desk(
  val glance: WristGlance,
  val view: WristView,
  val press: (WristTile) -> Unit,
  val adjust: (WristTile) -> Unit,
) {
  private val views = view.tiles.associateBy { it.id }

  fun of(tile: WristTile) = views[tile.id]
}

/** [rooms] is for a list over several rooms, which says which one. */
private fun ScalingLazyListScope.tiles(desk: Desk, ids: List<String>, rooms: Boolean = false) {
  items(ids.mapNotNull(desk.glance::tile), key = { it.id }) { tile ->
    val now = desk.of(tile)
    WatchTile(
      icon = painterResource(tile.drawable),
      title = tile.name,
      detail = listOfNotNull(tile.room.takeIf { rooms }, tile.text)
        .filter { it.isNotEmpty() }
        .joinToString(" · "),
      on = now?.on ?: tile.on,
      ready = now?.ready == true,
      note = now?.words,
      hint = tile.press?.label,
      onPress = tile.press?.let { { desk.press(tile) } },
      onMore = tile.dial?.let { { desk.adjust(tile) } },
    )
  }
}

@Composable
fun Pages(model: WristModel) {
  val state by model.state.collectAsState()
  val now by model.now.collectAsState()
  val haptics = LocalHapticFeedback.current
  val pages = rememberSwipeDismissableNavController()
  var asked by remember { mutableStateOf<WristTile?>(null) }
  val view = state.view(now)
  val glance = state.glance

  fun order(tile: WristTile, value: Double? = null, agreed: Boolean = false) {
    val left = model.order(tile, value, agreed)
    haptics.performHapticFeedback(
      if (left) HapticFeedbackType.Confirm else HapticFeedbackType.Reject,
    )
  }

  asked?.let { tile ->
    val label = tile.press?.label ?: "Open"
    // Back and the swipe are a no as well: the page below has not moved.
    return WatchAsk(
      title = "$label ${tile.name}?",
      yes = label,
      onYes = {
        asked = null
        order(tile, agreed = true)
      },
      onNo = { asked = null },
    )
  }
  if (glance == null) {
    return WatchPage("Haus") {
      item { WatchHeading("Open Haus on your phone and sign in to your home.") }
    }
  }
  val desk = Desk(
    glance,
    view,
    press = { if (it.press?.ask == true) asked = it else order(it) },
    adjust = { pages.navigate("dial/${glance.tiles.indexOf(it)}") },
  )
  SwipeDismissableNavHost(pages, startDestination = "home") {
    composable("home") {
      Home(desk, state.route) { pages.navigate("room/$it") }
    }
    composable("room/{at}") { entry ->
      val room = glance.rooms.getOrNull(entry.arguments?.getString("at")?.toIntOrNull() ?: -1)
      WatchPage(room?.name ?: "Room", age = view.ageWords) { tiles(desk, room?.tiles.orEmpty()) }
    }
    composable("dial/{at}") { entry ->
      // The one that was opened, also when a newer picture has it in another place.
      val id = remember { glance.tiles.getOrNull(entry.arguments?.getString("at")?.toIntOrNull() ?: -1)?.id }
      Dial(id?.let(glance::tile), desk, glance.control && state.route != WristRoute.None) { tile, value ->
        order(tile, value)
      }
    }
  }
}

@Composable
private fun Home(desk: Desk, route: WristRoute, openRoom: (Int) -> Unit) {
  val glance = desk.glance
  WatchPage(glance.name, age = desk.view.ageWords) {
    items(glance.alerts, key = { "alert ${it.id}" }) { alert ->
      WatchTile(
        icon = painterResource(R.drawable.haus),
        title = alert.title,
        detail = "",
        note = WatchNote.Trouble(alert.text),
      )
    }
    tiles(desk, glance.favorites, rooms = true)
    if (glance.scenes.isNotEmpty()) {
      item { WatchHeading("Scenes") }
      tiles(desk, glance.scenes.filter { it !in glance.favorites })
    }
    if (glance.rooms.isNotEmpty()) {
      item { WatchHeading("Rooms") }
      items(glance.rooms.size) { at ->
        val room = glance.rooms[at]
        WatchTile(
          icon = painterResource(R.drawable.other),
          title = room.name,
          detail = if (room.tiles.size == 1) "1 device" else "${room.tiles.size} devices",
          onPress = { openRoom(at) },
        )
      }
    }
    item { WatchHeading(route.words) }
  }
}

@Composable
private fun Dial(tile: WristTile?, desk: Desk, reachable: Boolean, settled: (WristTile, Double) -> Unit) {
  val dial = tile?.dial
  if (tile == null || dial == null || dial.max <= dial.min) {
    return WatchPage("Gone") { item { WatchAge("This device is not here any more") } }
  }
  val now = desk.of(tile)
  WatchDial(
    title = "${tile.name}, ${dial.label}",
    value = (now?.value ?: dial.value).toFloat(),
    range = dial.min.toFloat()..dial.max.toFloat(),
    turn = { value, clicks -> dial.copy(value = value.toDouble()).turned(clicks).toFloat() },
    format = { dial.spoken(it.toDouble()) },
    onSettled = { settled(tile, it.toDouble()) },
    // While one value is on its way the crown may already go on to the next.
    ready = reachable && tile.live,
    note = now?.words,
  )
}

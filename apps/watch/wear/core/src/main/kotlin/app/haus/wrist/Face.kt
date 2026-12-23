/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.wrist

import kotlin.math.abs
import kotlin.math.floor
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// `packages/core/src/wrist/face.ts` in Kotlin. `VectorTest` holds the two together: a change goes
// there first, and then here until the vectors pass.

@Serializable
enum class WristRoute {
  @SerialName("phone") Phone,
  @SerialName("hub") Hub,
  @SerialName("none") None,
}

@Serializable
data class WristPending(
  val order: WristOrder,
  val phase: WristPhase,
  val reason: WristReason? = null,
  val at: Long,
) {
  internal val waiting get() = phase == WristPhase.Sent || phase == WristPhase.Accepted

  /** `sending`, `sent`, `done`, `uncertain` or the reason of a refusal. */
  internal val note: String
    get() = when (phase) {
      WristPhase.Sent -> "sending"
      WristPhase.Accepted -> "sent"
      WristPhase.Confirmed -> "done"
      WristPhase.Uncertain -> "uncertain"
      WristPhase.Refused -> (reason ?: WristReason.Failed).code
    }
}

@Serializable
data class WristState(
  val route: WristRoute = WristRoute.None,
  val glance: WristGlance? = null,
  val heard: Long = 0,
  val orders: List<WristPending> = emptyList(),
) {
  /** Orders that left and have no answer. After a break the watch asks about these, and only asks. */
  val unanswered: List<String>
    get() = orders.filter { it.phase == WristPhase.Sent }.map { it.order.id }
}

sealed interface WristEvent {
  val at: Long

  data class Route(val route: WristRoute, override val at: Long) : WristEvent

  data class Glance(val glance: WristGlance, override val at: Long) : WristEvent

  /** The person signed out or was removed. Nothing about the home stays on the wrist. */
  data class Gone(override val at: Long) : WristEvent

  /** A turn of the crown ends in a value. Without one it is a tap. */
  data class Order(
    val id: String,
    val tile: String,
    val value: Double? = null,
    val asked: Boolean = false,
    override val at: Long,
  ) : WristEvent

  data class Receipt(val receipt: WristReceipt, override val at: Long) : WristEvent

  data class Tick(override val at: Long) : WristEvent
}

/** How long the end of an order is shown. */
private const val SHOWN_MS = 4_000L

/** Halves go up, also below zero. */
private fun nearest(value: Double): Double = floor(value + 0.5)

/** The value after some clicks of the crown, on a step of the dial and within its ends. */
fun WristDial.turned(clicks: Int): Double {
  val steps = nearest((value - min) / step) + clicks
  return nearest((min + steps * step).coerceIn(min, max) * 100) / 100
}

fun WristDial.spoken(value: Double): String {
  val number = if (value == floor(value)) value.toLong().toString() else "%.1f".format(value)
  return if (unit == "K") "$number K" else "$number$unit"
}

/** Whether the picture of the home already shows what the order was for. */
private fun shows(tile: WristTile?, order: WristOrder): Boolean {
  if (tile == null || !tile.live) return false
  order.want?.let { return tile.on == (it == WristWant.On) }
  // Devices round: 60 % comes back as 59.
  val value = order.value ?: return false
  val dial = tile.dial ?: return false
  return abs(dial.value - value) <= dial.step / 2
}

/** The order for a tap or a turn, or nothing where the tile offers none. */
private fun WristState.newOrder(event: WristEvent.Order): WristPending? {
  val glance = glance ?: return null
  val tile = glance.tile(event.tile) ?: return null
  val act = (if (event.value == null) tile.press?.act else tile.dial?.act) ?: return null
  // A second tap before the first has an answer is the same tap, by a person who saw nothing move.
  // A turn that goes on is not: where the crown stops is what the person wants.
  if (event.value == null && orders.any { it.waiting && it.order.tile == event.tile }) return null
  val order = WristOrder(
    schema = WRIST_SCHEMA,
    id = event.id,
    home = glance.home,
    tile = tile.id,
    act = act,
    want = if (event.value == null) tile.press?.want else null,
    value = event.value?.let { tile.dial?.copy(value = it)?.turned(0) },
    asked = if (event.asked) true else null,
    waits = ORDER_MS,
  )
  val refusal = when {
    !glance.control -> WristReason.LookOnly
    // Nothing waits on a watch for a better moment. A door must not open an hour later.
    route == WristRoute.None || !tile.live -> WristReason.Offline
    event.value == null && tile.press?.ask == true && !event.asked -> WristReason.AskFirst
    else -> null
  }
  return WristPending(
    order,
    if (refusal == null) WristPhase.Sent else WristPhase.Refused,
    refusal,
    event.at,
  )
}

private fun WristState.sees(event: WristEvent.Glance): WristState {
  val before = glance
  val next = event.glance
  if (next.schema != WRIST_SCHEMA) return this
  if (before != null && before.source == next.source && next.number < before.number) return this
  // Another home knows nothing about what was asked of the last one.
  val known = if (before != null && before.home != next.home) emptyList() else orders
  return copy(
    glance = next,
    heard = event.at,
    orders = known.map {
      if (it.waiting && shows(next.tile(it.order.tile), it.order)) {
        it.copy(phase = WristPhase.Confirmed, at = event.at)
      } else {
        it
      }
    },
  )
}

fun WristState.after(event: WristEvent): WristState = when (event) {
  is WristEvent.Route -> copy(route = event.route)
  is WristEvent.Glance -> sees(event)
  is WristEvent.Gone -> WristState(route = route)
  is WristEvent.Order -> newOrder(event)?.let { next ->
    copy(orders = orders.filter { it.order.tile != next.order.tile } + next)
  } ?: this
  is WristEvent.Receipt -> copy(
    orders = orders.map {
      val (id, phase, reason) = event.receipt
      if (it.order.id == id && it.waiting && it.phase != phase) {
        it.copy(phase = phase, reason = reason, at = event.at)
      } else {
        it
      }
    },
  )
  is WristEvent.Tick -> copy(
    orders = orders
      .filter { it.phase == WristPhase.Sent || event.at - it.at < SHOWN_MS }
      .map {
        if (it.phase == WristPhase.Sent && event.at - it.at >= ORDER_MS) {
          it.copy(phase = WristPhase.Uncertain, at = event.at)
        } else {
          it
        }
      },
  )
}

@Serializable
enum class WristAge {
  @SerialName("now") Now,
  @SerialName("old") Old,
  @SerialName("none") None,
}

@Serializable
data class WristTileView(
  val id: String,
  /** As it will be when the order that is on its way is carried out. */
  val on: Boolean,
  val value: Double? = null,
  val note: String? = null,
  /** A tap or a turn does something now. */
  val ready: Boolean,
)

@Serializable
data class WristView(val age: WristAge, val minutes: Int, val tiles: List<WristTileView>)

fun WristState.view(now: Long): WristView {
  val glance = glance ?: return WristView(WristAge.None, 0, emptyList())
  val passed = (now - heard).coerceAtLeast(0)
  val fresh = route != WristRoute.None && glance.live && passed <= FRESH_MS
  return WristView(
    age = if (fresh) WristAge.Now else WristAge.Old,
    minutes = (passed / 60_000).toInt(),
    tiles = glance.tiles.map { tile ->
      val pending = orders.firstOrNull { it.order.tile == tile.id }
      val expected = pending?.takeIf { it.waiting }?.order
      WristTileView(
        id = tile.id,
        on = expected?.want?.let { it == WristWant.On } ?: tile.on,
        value = expected?.value ?: tile.dial?.value,
        note = pending?.note,
        ready = glance.control && route != WristRoute.None && tile.live &&
          (tile.press != null || tile.dial != null) && expected == null,
      )
    },
  )
}

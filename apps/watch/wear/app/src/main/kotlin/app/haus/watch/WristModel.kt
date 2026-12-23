/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import android.content.Context
import app.haus.wrist.WristAnswer
import app.haus.wrist.WristEvent
import app.haus.wrist.WristGlance
import app.haus.wrist.WristPhase
import app.haus.wrist.WristRequest
import app.haus.wrist.WristRoute
import app.haus.wrist.WristState
import app.haus.wrist.WristTile
import app.haus.wrist.after
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** A way from the watch to the home. It gives nothing when it did not bring an answer. */
interface WristWay {
  suspend fun ask(request: WristRequest): WristAnswer?
}

/**
 * What the watch shows, and the only place that sends anything. `:core` decides; this has the
 * clock and the radio. The app, the tile and the service for the phone share one.
 */
class WristModel private constructor(context: Context) {
  private val shelf = Shelf(context)
  private val phone = PhoneLink(context)
  val hub = HubLink(Keys(context))
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val current = MutableStateFlow(
    shelf.read()?.let { (glance, at) -> WristState().after(WristEvent.Glance(glance, at)) }
      ?: WristState(),
  )
  private val clock = MutableStateFlow(System.currentTimeMillis())
  val state: StateFlow<WristState> = current.asStateFlow()
  val now: StateFlow<Long> = clock.asStateFlow()

  fun look() {
    clock.value = System.currentTimeMillis()
  }

  private fun happen(event: WristEvent) = current.update { it.after(event) }

  /** The phone when it is near: it has the home open and its radio costs the watch little. */
  private suspend fun ways(): List<Pair<WristRoute, WristWay>> = buildList {
    if (phone.near()) add(WristRoute.Phone to phone)
    if (hub.signedIn) add(WristRoute.Hub to hub)
  }

  /** Runs while the app is on the screen and ends with it. */
  suspend fun follow() {
    wake()
    var seconds = 0
    while (currentCoroutineContext().isActive) {
      delay(1_000)
      look()
      happen(WristEvent.Tick(clock.value))
      seconds += 1
      // The phone says by itself when something changes. The hub is asked.
      if (seconds % (if (state.value.route == WristRoute.Phone) 30 else 5) == 0) wake()
    }
  }

  /** Finds a way, reads the home and asks what became of orders without an answer. */
  suspend fun wake() {
    for ((route, way) in ways()) {
      val answer = way.tryAsk(WristRequest.Glance)?.takeIf { it.asleep != true } ?: continue
      happen(WristEvent.Route(route, System.currentTimeMillis()))
      take(answer)
      for (id in state.value.unanswered) way.tryAsk(WristRequest.about(id))?.let(::take)
      return
    }
    happen(WristEvent.Route(WristRoute.None, System.currentTimeMillis()))
  }

  /** A tap, or a turn of the crown that ended at a value. Says whether it left the watch. */
  fun order(tile: WristTile, value: Double? = null, asked: Boolean = false): Boolean {
    val id = UUID.randomUUID().toString()
    happen(WristEvent.Order(id, tile.id, value, asked, System.currentTimeMillis()))
    val pending = state.value.orders.firstOrNull { it.order.id == id } ?: return false
    if (pending.phase != WristPhase.Sent) return false
    val route = state.value.route
    scope.launch {
      // One way, the one that the picture came by. Another could carry the same order out again.
      val way = ways().firstOrNull { it.first == route }?.second ?: return@launch
      way.tryAsk(WristRequest.order(pending.order))?.let(::take)
    }
    return true
  }

  /** The phone left a new picture, or says that it has no home any more. */
  fun receive(glance: WristGlance?) {
    val at = System.currentTimeMillis()
    happen(if (glance == null) WristEvent.Gone(at) else WristEvent.Glance(glance, at))
    keep()
  }

  private fun take(answer: WristAnswer) {
    val at = System.currentTimeMillis()
    if (answer.gone == true) happen(WristEvent.Gone(at))
    answer.glance?.let { happen(WristEvent.Glance(it, at)) }
    answer.receipt?.let { happen(WristEvent.Receipt(it, at)) }
    look()
    keep()
  }

  private fun keep() = with(state.value) { shelf.keep(glance, heard) }

  private suspend fun WristWay.tryAsk(request: WristRequest): WristAnswer? = try {
    ask(request)
  } catch (stopped: CancellationException) {
    throw stopped
  } catch (_: Exception) {
    null
  }

  companion object {
    @Volatile
    private var one: WristModel? = null

    fun of(context: Context): WristModel = one ?: synchronized(this) {
      one ?: WristModel(context.applicationContext).also { one = it }
    }
  }
}

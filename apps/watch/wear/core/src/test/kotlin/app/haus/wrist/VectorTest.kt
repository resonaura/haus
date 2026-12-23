/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.wrist

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.Serializable

@Serializable
private data class Event(
  val type: String,
  val at: Long,
  val route: WristRoute? = null,
  val glance: WristGlance? = null,
  val id: String? = null,
  val tile: String? = null,
  val value: Double? = null,
  val asked: Boolean = false,
  val receipt: WristReceipt? = null,
) {
  fun read(): WristEvent = when (type) {
    "route" -> WristEvent.Route(route!!, at)
    "glance" -> WristEvent.Glance(glance!!, at)
    "gone" -> WristEvent.Gone(at)
    "order" -> WristEvent.Order(id!!, tile!!, value, asked, at)
    "receipt" -> WristEvent.Receipt(receipt!!, at)
    "tick" -> WristEvent.Tick(at)
    else -> error("The event $type is new. Teach it to Face.kt.")
  }
}

@Serializable
private data class Scenario(
  val name: String,
  val events: List<Event>,
  val look: Long,
  val state: WristState,
  val ask: List<String>,
  val view: WristView,
)

@Serializable
private data class Turn(val dial: WristDial, val clicks: Int, val value: Double)

@Serializable
private data class Vectors(val schema: Int, val scenarios: List<Scenario>, val dials: List<Turn>)

/** The watch does what `packages/core/src/wrist` does. */
class VectorTest {
  private val vectors =
    WristJson.decodeFromString<Vectors>(File(System.getProperty("haus.vectors")).readText())

  @Test
  fun `every scenario ends as in the reference`() {
    assertEquals(WRIST_SCHEMA, vectors.schema)
    assertTrue(vectors.scenarios.isNotEmpty())
    for (scenario in vectors.scenarios) {
      val state = scenario.events.fold(WristState()) { state, event -> state.after(event.read()) }
      assertEquals(scenario.state, state, scenario.name)
      assertEquals(scenario.ask, state.unanswered, scenario.name)
      assertEquals(scenario.view, state.view(scenario.look), scenario.name)
    }
  }

  @Test
  fun `the crown stops where the reference stops`() {
    for ((dial, clicks, value) in vectors.dials) assertEquals(value, dial.turned(clicks), 0.000_1)
  }

  @Test
  fun `a message of a newer phone is still read`() {
    val receipt = """{"id":"a","phase":"refused","reason":"moon_phase","extra":1}"""
    assertEquals(
      WristReceipt("a", WristPhase.Refused, WristReason.Failed),
      WristJson.decodeFromString<WristReceipt>(receipt),
    )
  }

  @Test
  fun `a question is written as the phone reads it`() {
    assertEquals(
      """{"ask":"about","id":"tap-1"}""",
      WristJson.encodeToString(WristRequest.serializer(), WristRequest.about("tap-1")),
    )
  }
}

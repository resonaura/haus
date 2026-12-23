/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.wrist

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json

// The messages of `packages/core/src/wrist/contract.ts`. A field that this app does not know is
// skipped, and an icon or a unit from a newer phone becomes an ordinary one.

const val WRIST_SCHEMA = 1
const val ORDER_MS = 10_000L
const val FRESH_MS = 90_000L

val WristJson = Json {
  ignoreUnknownKeys = true
  explicitNulls = false
}

@Serializable
enum class WristWant {
  @SerialName("on") On,
  @SerialName("off") Off,
}

@Serializable
data class WristPress(
  val act: String,
  val label: String,
  val want: WristWant? = null,
  val ask: Boolean? = null,
)

@Serializable
data class WristDial(
  val act: String,
  val label: String,
  val value: Double,
  val min: Double,
  val max: Double,
  val step: Double,
  val unit: String,
)

@Serializable
data class WristTile(
  val id: String,
  val name: String,
  val room: String? = null,
  val icon: String,
  val text: String,
  val on: Boolean,
  val live: Boolean,
  val press: WristPress? = null,
  val dial: WristDial? = null,
)

@Serializable
data class WristRoom(val id: String, val name: String, val tiles: List<String>)

@Serializable
data class WristAlert(val id: String, val title: String, val text: String)

@Serializable
data class WristGlance(
  val schema: Int,
  val source: String,
  val number: Int,
  val home: String,
  val name: String,
  val control: Boolean,
  val live: Boolean,
  val tiles: List<WristTile>,
  val favorites: List<String>,
  val scenes: List<String>,
  val rooms: List<WristRoom>,
  val alerts: List<WristAlert>,
  val lightsOn: Int,
) {
  fun tile(id: String): WristTile? = tiles.firstOrNull { it.id == id }
}

@Serializable
data class WristOrder(
  val schema: Int,
  val id: String,
  val home: String,
  val tile: String,
  val act: String,
  val want: WristWant? = null,
  val value: Double? = null,
  val asked: Boolean? = null,
  val waits: Long,
)

@Serializable
enum class WristPhase {
  /** It has left the watch and nobody has answered. Only the watch itself says this. */
  @SerialName("sent") Sent,
  @SerialName("accepted") Accepted,
  @SerialName("confirmed") Confirmed,
  @SerialName("refused") Refused,
  @SerialName("uncertain") Uncertain,
}

@Serializable(with = WristReasonSerializer::class)
enum class WristReason(val code: String) {
  LookOnly("look_only"),
  OtherHome("other_home"),
  Changed("changed"),
  Offline("offline"),
  Late("late"),
  AskFirst("ask_first"),
  Unknown("unknown"),
  Failed("failed"),
}

/** A reason from a newer phone is still a refusal. */
internal object WristReasonSerializer : KSerializer<WristReason> {
  override val descriptor = PrimitiveSerialDescriptor("WristReason", PrimitiveKind.STRING)

  override fun deserialize(decoder: Decoder): WristReason {
    val code = decoder.decodeString()
    return WristReason.entries.firstOrNull { it.code == code } ?: WristReason.Failed
  }

  override fun serialize(encoder: Encoder, value: WristReason) = encoder.encodeString(value.code)
}

@Serializable
data class WristReceipt(val id: String, val phase: WristPhase, val reason: WristReason? = null)

@Serializable
data class WristAnswer(
  val asleep: Boolean? = null,
  val gone: Boolean? = null,
  val glance: WristGlance? = null,
  val receipt: WristReceipt? = null,
)

/** A question to the phone. To a hub the same goes with paths. */
@Serializable
data class WristRequest(val ask: String, val order: WristOrder? = null, val id: String? = null) {
  companion object {
    val Glance = WristRequest("glance")
    fun order(order: WristOrder) = WristRequest("order", order = order)
    fun about(id: String) = WristRequest("about", id = id)
  }
}

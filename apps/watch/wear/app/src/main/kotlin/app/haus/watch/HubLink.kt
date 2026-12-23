/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import app.haus.wrist.ORDER_MS
import app.haus.wrist.WRIST_SCHEMA
import app.haus.wrist.WristAnswer
import app.haus.wrist.WristGlance
import app.haus.wrist.WristJson
import app.haus.wrist.WristOrder
import app.haus.wrist.WristReceipt
import app.haus.wrist.WristRequest
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/**
 * What the phone hands over so that the watch can go to the hub itself: where it is, and a grant
 * that works once. The session of the phone is not in it.
 */
@Serializable
private data class Invitation(val schema: Int, val hubUrl: String, val grant: JsonElement)

/** The session of this watch. It is a device of the home like any other and can be removed there. */
@Serializable
data class HubSession(
  val hubUrl: String,
  val sessionId: String,
  val sessionToken: String,
  val refreshToken: String? = null,
)

@Serializable
private data class PairBody(val grant: JsonElement)

@Serializable
private data class RefreshBody(val sessionId: String, val refreshToken: String)

@Serializable
private data class Signed(val credentials: HubSession? = null)

private class Said(val status: Int, val body: String)

/** The hub, over the network that the watch is on. */
class HubLink(private val keys: Keys) : WristWay {
  @Volatile
  private var session = keys.read()
  private val renewing = Mutex()

  val signedIn: Boolean get() = session != null

  suspend fun accept(text: String): Boolean = runCatching {
    val invitation = WristJson.decodeFromString(Invitation.serializer(), text)
    if (invitation.schema != WRIST_SCHEMA) return false
    val body = WristJson.encodeToString(PairBody.serializer(), PairBody(invitation.grant))
    val said = send("POST", invitation.hubUrl + "/api/auth/pair", body)
    // The way that worked, and not what the hub believes about its own address.
    said.status < 300 && take(said, invitation.hubUrl)
  }.getOrDefault(false)

  private fun take(said: Said, hubUrl: String): Boolean {
    val next = WristJson.decodeFromString(Signed.serializer(), said.body).credentials ?: return false
    session = next.copy(hubUrl = hubUrl).also(keys::write)
    return true
  }

  override suspend fun ask(request: WristRequest): WristAnswer? {
    val before = session ?: return null
    var said = once(before, request)
    if (said.status == HttpURLConnection.HTTP_UNAUTHORIZED) {
      val next = renewed(before) ?: return WristAnswer(gone = true)
      said = once(next, request)
    }
    if (said.status >= 300) return null
    return if (request.ask == "glance") {
      WristAnswer(glance = WristJson.decodeFromString(WristGlance.serializer(), said.body))
    } else {
      WristAnswer(receipt = WristJson.decodeFromString(WristReceipt.serializer(), said.body))
    }
  }

  private suspend fun once(session: HubSession, request: WristRequest): Said {
    val root = session.hubUrl + "/api/wrist"
    return when (request.ask) {
      "order" -> send(
        "POST",
        "$root/orders",
        WristJson.encodeToString(WristOrder.serializer(), requireNotNull(request.order)),
        session.sessionToken,
      )
      "about" -> send("GET", "$root/orders/${request.id}", token = session.sessionToken)
      else -> send("GET", root, token = session.sessionToken)
    }
  }

  /** A session that ended is renewed once. One that was taken away is forgotten. */
  private suspend fun renewed(before: HubSession): HubSession? = renewing.withLock {
    session?.takeIf { it.sessionToken != before.sessionToken }?.let { return it }
    val refresh = before.refreshToken
    if (refresh != null) {
      val body = WristJson.encodeToString(
        RefreshBody.serializer(),
        RefreshBody(before.sessionId, refresh),
      )
      val said = send("POST", before.hubUrl + "/api/auth/refresh", body)
      if (said.status < 300 && take(said, before.hubUrl)) return session
    }
    keys.clear()
    session = null
    null
  }

  private suspend fun send(method: String, address: String, body: String? = null, token: String? = null): Said =
    withContext(Dispatchers.IO) {
      val url = URL(address)
      // Plain HTTP is for the network at home and for nothing else.
      if (url.protocol != "https" && !isLocal(url.host)) throw IOException("not a local address")
      val connection = url.openConnection() as HttpURLConnection
      try {
        connection.requestMethod = method
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 4_000
        connection.readTimeout = ORDER_MS.toInt()
        token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
        body?.let {
          connection.doOutput = true
          connection.setRequestProperty("Content-Type", "application/json")
          connection.outputStream.use { stream -> stream.write(it.toByteArray()) }
        }
        val status = connection.responseCode
        val stream = if (status < 400) connection.inputStream else connection.errorStream
        Said(status, stream?.use { it.readBytes().decodeToString() }.orEmpty())
      } finally {
        connection.disconnect()
      }
    }

  private fun isLocal(host: String): Boolean = InetAddress.getAllByName(host).all {
    it.isSiteLocalAddress || it.isLinkLocalAddress || it.isLoopbackAddress ||
      // fc00::/7, which Java has no name for.
      (it.address.size == 16 && (it.address[0].toInt() and 0xfe) == 0xfc)
  }
}

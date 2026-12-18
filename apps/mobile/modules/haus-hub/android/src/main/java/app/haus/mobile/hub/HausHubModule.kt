/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.mobile.hub

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import java.io.IOException
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

private class Leaf(private val pin: String) : X509TrustManager {
  init { require(pin.matches(Regex("[a-f0-9]{64}"))) }
  fun matches(leaf: X509Certificate): Boolean {
    val digest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
    return digest.joinToString("") { "%02x".format(it) } == pin
  }
  override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
    val cert = chain.firstOrNull() ?: throw CertificateException()
    if (!matches(cert) || cert.subjectX500Principal != cert.issuerX500Principal) throw CertificateException()
    cert.checkValidity()
    cert.verify(cert.publicKey)
  }
  override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
    throw CertificateException()
  }
  override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
}

// OkHttp is already supplied by React Native. Never change the platform trust store or shared client.
class HausHubModule : Module() {
  private var live: WebSocket? = null
  private var liveId = 0
  private var cache: Pair<String, OkHttpClient>? = null

  @Synchronized private fun client(pin: String): OkHttpClient {
    cache?.let { if (it.first == pin) return it.second }
    val trust = Leaf(pin)
    val context = SSLContext.getInstance("TLS")
    context.init(null, arrayOf(trust), null)
    val value = OkHttpClient.Builder()
      .sslSocketFactory(context.socketFactory, trust)
      .hostnameVerifier { _, session -> trust.matches(session.peerCertificates.first() as X509Certificate) }
      .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
      .connectTimeout(10, TimeUnit.SECONDS).readTimeout(95, TimeUnit.SECONDS)
      .build()
    cache?.second?.connectionPool?.evictAll()
    cache = pin to value
    return value
  }

  private fun request(url: String, headers: Map<String, String>): Request.Builder {
    require(url.startsWith("https://") || url.startsWith("wss://"))
    val builder = Request.Builder().url(url)
    headers.forEach { (name, value) -> builder.header(name, value) }
    return builder
  }

  override fun definition() = ModuleDefinition {
    Name("HausHub")
    Events("live")
    AsyncFunction("request") { url: String, pin: String, method: String, headers: Map<String, String>, body: String, promise: Promise ->
      val payload = if (method == "GET") null else body.toRequestBody()
      val req = request(url, headers).method(method, payload).build()
      client(pin).newCall(req).enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
          promise.reject("hub_request_failed", "Secure Hub request failed", null)
        }
        override fun onResponse(call: Call, response: Response) {
          response.use {
            try {
              val source = response.body?.source()
              if (source != null && source.request(16385)) {
                promise.reject("response_too_large", "Hub response exceeds the buffer limit", null)
                return
              }
              promise.resolve(mapOf("status" to response.code, "body" to (source?.readUtf8() ?: ""),
                                    "etag" to (response.header("ETag") ?: "")))
            } catch (_: IOException) {
              promise.reject("hub_request_failed", "Secure Hub request failed", null)
            }
          }
        }
      })
    }
    AsyncFunction("open") { url: String, pin: String, headers: Map<String, String>, id: Int ->
      live?.cancel()
      liveId = id
      live = client(pin).newWebSocket(request(url, headers).build(), object : WebSocketListener() {
        private fun emit(kind: String, data: String = "") {
          sendEvent("live", mapOf("id" to id, "kind" to kind, "data" to data))
        }
        override fun onOpen(webSocket: WebSocket, response: Response) = emit("open")
        override fun onMessage(webSocket: WebSocket, text: String) {
          if (text.length <= 2048) emit("message", text) else webSocket.cancel()
        }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = emit("close")
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
          webSocket.close(1000, null)
          emit("close")
        }
      })
    }
    AsyncFunction("close") { id: Int ->
      if (liveId == id) {
        live?.cancel()
        live = null
      }
    }
    OnDestroy {
      live?.cancel()
      cache?.second?.dispatcher?.cancelAll()
      cache?.second?.connectionPool?.evictAll()
    }
  }
}

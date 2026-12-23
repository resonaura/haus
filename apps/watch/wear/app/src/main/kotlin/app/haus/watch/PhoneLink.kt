/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import android.content.Context
import app.haus.wrist.ORDER_MS
import app.haus.wrist.WristAnswer
import app.haus.wrist.WristGlance
import app.haus.wrist.WristJson
import app.haus.wrist.WristRequest
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.TaskCompletionSource
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.Node
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull

private const val GLANCE = "/haus/glance"
private const val ASK = "/haus/ask"
private const val INVITE = "/haus/invite"

/** The phone, through `modules/haus-wrist` there. */
class PhoneLink(private val context: Context) : WristWay {
  private suspend fun node(): Node? =
    Wearable.getNodeClient(context).connectedNodes.await().firstOrNull { it.isNearby }

  suspend fun near(): Boolean = runCatching { node() }.getOrNull() != null

  override suspend fun ask(request: WristRequest): WristAnswer? = withTimeoutOrNull(ORDER_MS) {
    val node = node() ?: return@withTimeoutOrNull null
    val body = WristJson.encodeToString(WristRequest.serializer(), request).toByteArray()
    val said = Wearable.getMessageClient(context).sendRequest(node.id, ASK, body).await()
    WristJson.decodeFromString(WristAnswer.serializer(), String(said, Charsets.UTF_8))
  }
}

/** What the phone sends by itself. The system starts this, also while the app does not run. */
class PhoneService : WearableListenerService() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

  override fun onDataChanged(events: DataEventBuffer) {
    for (event in events) {
      val item = event.dataItem
      if (event.type != DataEvent.TYPE_CHANGED || item.uri.path != GLANCE) continue
      val text = DataMapItem.fromDataItem(item).dataMap.getString("glance") ?: continue
      val glance = if (text.isEmpty()) {
        null
      } else {
        runCatching { WristJson.decodeFromString(WristGlance.serializer(), text) }.getOrNull() ?: continue
      }
      scope.launch { WristModel.of(this@PhoneService).receive(glance) }
    }
  }

  override fun onRequest(node: String, path: String, request: ByteArray): Task<ByteArray>? {
    if (path != INVITE) return null
    val answer = TaskCompletionSource<ByteArray>()
    scope.launch {
      val joined = WristModel.of(this@PhoneService).hub.accept(String(request, Charsets.UTF_8))
      answer.setResult((if (joined) "joined" else "refused").toByteArray())
    }
    return answer.task
  }
}

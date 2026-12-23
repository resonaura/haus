/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.mobile.wrist

import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.TaskCompletionSource
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** Between the service that Google Play starts and the module that JavaScript sees. */
internal object HausWristRadio {
  const val GLANCE = "/haus/glance"
  const val ASK = "/haus/ask"
  const val INVITE = "/haus/invite"

  /** The app on the watch declares this, so a watch without it is not one of ours. */
  const val WATCH = "haus_watch"

  private val replies = ConcurrentHashMap<String, TaskCompletionSource<ByteArray>>()

  @Volatile
  var onQuestion: ((id: String, body: String) -> Unit)? = null

  /** The answer of JavaScript. Without it running the watch hears that at once and does not wait. */
  fun ask(body: String): Task<ByteArray> {
    val answer = TaskCompletionSource<ByteArray>()
    val listener = onQuestion
    if (listener == null) {
      answer.setResult("""{"asleep":true}""".toByteArray())
    } else {
      val id = UUID.randomUUID().toString()
      replies[id] = answer
      listener(id, body)
    }
    return answer.task
  }

  fun answer(id: String, body: String) {
    replies.remove(id)?.trySetResult(body.toByteArray())
  }
}

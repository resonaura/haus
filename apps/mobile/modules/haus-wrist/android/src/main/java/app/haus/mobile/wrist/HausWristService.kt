/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.mobile.wrist

import com.google.android.gms.tasks.Task
import com.google.android.gms.wearable.WearableListenerService

/** Hears the watch. Only watches with an app of the same signature reach it. */
class HausWristService : WearableListenerService() {
  override fun onRequest(node: String, path: String, request: ByteArray): Task<ByteArray>? =
    if (path == HausWristRadio.ASK && request.size <= 4096) {
      HausWristRadio.ask(String(request, Charsets.UTF_8))
    } else {
      null
    }
}

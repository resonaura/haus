/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.mobile.wrist

import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.CapabilityInfo
import com.google.android.gms.wearable.Node
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class HausWristModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  @Volatile
  private var watch: Node? = null

  private val changed = CapabilityClient.OnCapabilityChangedListener { found(it) }

  /** The nearest watch that has the app. */
  private fun found(info: CapabilityInfo) {
    watch = info.nodes.minByOrNull { if (it.isNearby) 0 else 1 }
    sendEvent("watch", emptyMap<String, Any>())
  }

  private fun supported(): Boolean =
    GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS

  override fun definition() = ModuleDefinition {
    Name("HausWrist")
    Events("request", "watch")
    Constant("supported") { supported() }

    OnCreate {
      if (!supported()) return@OnCreate
      val capabilities = Wearable.getCapabilityClient(context)
      capabilities.addListener(changed, HausWristRadio.WATCH)
      capabilities.getCapability(HausWristRadio.WATCH, CapabilityClient.FILTER_ALL)
        .addOnSuccessListener { found(it) }
    }

    OnDestroy {
      HausWristRadio.onQuestion = null
      if (supported()) Wearable.getCapabilityClient(context).removeListener(changed)
    }

    Function("watch") {
      watch?.let { mapOf("id" to "watch-${it.id}", "name" to it.displayName, "app" to true) }
    }

    // The watch reads the last of these also when the phone is away.
    Function("push") { glance: String ->
      val item = PutDataMapRequest.create(HausWristRadio.GLANCE).apply {
        dataMap.putString("glance", glance)
        // An item that is like the last one is not delivered.
        dataMap.putLong("at", System.currentTimeMillis())
      }
      Wearable.getDataClient(context).putDataItem(item.asPutDataRequest().setUrgent())
      Unit
    }

    Function("listen") {
      HausWristRadio.onQuestion = { id, body ->
        sendEvent("request", mapOf("id" to id, "body" to body, "waited" to 0))
      }
    }

    Function("answer") { id: String, body: String -> HausWristRadio.answer(id, body) }

    AsyncFunction("invite") { invitation: String, promise: Promise ->
      val node = watch ?: return@AsyncFunction promise.resolve(false)
      Wearable.getMessageClient(context)
        .sendRequest(node.id, HausWristRadio.INVITE, invitation.toByteArray())
        .addOnSuccessListener { promise.resolve(String(it, Charsets.UTF_8) == "joined") }
        .addOnFailureListener { promise.resolve(false) }
    }
  }
}

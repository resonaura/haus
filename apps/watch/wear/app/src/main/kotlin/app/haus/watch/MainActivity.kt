/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.wear.ambient.AmbientLifecycleObserver
import dev.kazumigx.watch.WatchThemed

class MainActivity : ComponentActivity() {
  private var ambient by mutableStateOf(false)

  private val model by lazy { WristModel.of(this) }

  private val dimming = object : AmbientLifecycleObserver.AmbientLifecycleCallback {
    override fun onEnterAmbient(ambientDetails: AmbientLifecycleObserver.AmbientDetails) {
      ambient = true
    }

    /** Once a minute: how old the picture is has changed, and nothing else is looked up. */
    override fun onUpdateAmbient() = model.look()

    override fun onExitAmbient() {
      ambient = false
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    lifecycle.addObserver(AmbientLifecycleObserver(this, dimming))
    setContent {
      val owner = LocalLifecycleOwner.current
      // It follows the home while somebody looks, and stops with the display.
      LaunchedEffect(owner, ambient) {
        if (!ambient) owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { model.follow() }
      }
      WatchThemed(ambient = ambient) { Pages(model) }
    }
  }
}

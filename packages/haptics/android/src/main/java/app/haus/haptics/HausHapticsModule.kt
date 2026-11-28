/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.haptics

import android.os.Build
import android.media.AudioAttributes
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.androidContext
import io.github.expo.modules.v2.react.currentActivity

/** Optional expressive effects. Regular UI feedback uses Android's action-oriented haptic API. */
@ExpoModule("HausVibration")
class HausHapticsModule : Module() {
  private val motor: Vibrator?
    get() = if (Build.VERSION.SDK_INT >= 31) {
      androidContext.getSystemService(VibratorManager::class.java)?.defaultVibrator
    } else androidContext.getSystemService(Vibrator::class.java)

  private fun allowed(vibrator: Vibrator): Boolean =
    currentActivity?.hasWindowFocus() == true && vibrator.hasVibrator() &&
      Settings.System.getInt(androidContext.contentResolver, Settings.System.HAPTIC_FEEDBACK_ENABLED, 1) != 0

  private fun play(vibrator: Vibrator, effect: VibrationEffect) {
    if (Build.VERSION.SDK_INT >= 33) {
      val attributes = VibrationAttributes.Builder()
        .setUsage(VibrationAttributes.USAGE_TOUCH)
        .build()
      vibrator.vibrate(effect, attributes)
    } else {
      val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
      vibrator.vibrate(effect, attributes)
    }
  }

  @JS
  fun playPreset(preset: String): Boolean {
    val vibrator = motor ?: return false
    if (Build.VERSION.SDK_INT < 30 || !allowed(vibrator)) return false
    val id = when (preset) {
      "click" -> VibrationEffect.EFFECT_CLICK
      "double-click" -> VibrationEffect.EFFECT_DOUBLE_CLICK
      "tick" -> VibrationEffect.EFFECT_TICK
      "heavy-click" -> VibrationEffect.EFFECT_HEAVY_CLICK
      else -> throw IllegalArgumentException("Invalid vibration preset")
    }
    if (vibrator.areEffectsSupported(id).firstOrNull() != Vibrator.VIBRATION_EFFECT_SUPPORT_YES) return false
    play(vibrator, VibrationEffect.createPredefined(id))
    return true
  }

  @JS
  fun playWaveform(durations: List<Int>, amplitudes: List<Int>): Boolean {
    require(durations.size in 1..32 && durations.size == amplitudes.size)
    require(durations.all { it in 1..250 } && durations.sum() <= 500)
    require(amplitudes.all { it in 0..255 } && amplitudes.any { it > 0 })
    val vibrator = motor ?: return false
    if (Build.VERSION.SDK_INT < 26 || !allowed(vibrator)) return false
    if (!vibrator.hasAmplitudeControl() && amplitudes.any { it in 1..254 }) return false
    play(vibrator, VibrationEffect.createWaveform(durations.map { it.toLong() }.toLongArray(), amplitudes.toIntArray(), -1))
    return true
  }

  @JS
  fun cancel() { motor?.cancel() }
}

// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.audio

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class HausAudioModule : Module() {
  private var pendingPromise: Promise? = null
  private var pendingOptions: Map<String, Any>? = null
  private val calibrationRecorder = HausAudioCalibrationRecorder()

  override fun definition() = ModuleDefinition {
    Name("HausAudio")

    OnDestroy {
      calibrationRecorder.stop()
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != REQUEST_CODE_MEDIA_PROJECTION) return@OnActivityResult
      val promise = pendingPromise
      val options = pendingOptions
      pendingPromise = null
      pendingOptions = null
      if (promise == null || options == null) return@OnActivityResult

      val context = appContext.reactContext
      val data = payload.data
      if (context == null || payload.resultCode != Activity.RESULT_OK || data == null) {
        promise.resolve(false)
        return@OnActivityResult
      }
      startServiceWithProjection(context, payload.resultCode, data, options)
      promise.resolve(true)
    }

    AsyncFunction("checkMicrophonePermission") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
        PackageManager.PERMISSION_GRANTED
    }

    AsyncFunction("presentOutputRoutePicker") {
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        Intent("com.android.settings.panel.action.MEDIA_OUTPUT")
      } else {
        Intent(Settings.ACTION_SOUND_SETTINGS)
      }
      activity.startActivity(intent)
      true
    }

    AsyncFunction("startSystemAudioCapture") { options: Map<String, Any>, promise: Promise ->
      val activity = appContext.currentActivity
      val context = appContext.reactContext
      if (activity == null || context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
        promise.resolve(false)
        return@AsyncFunction
      }
      val mgr = context.getSystemService(MediaProjectionManager::class.java)
      if (mgr == null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      pendingPromise?.resolve(false)
      pendingPromise = promise
      pendingOptions = options
      activity.startActivityForResult(mgr.createScreenCaptureIntent(), REQUEST_CODE_MEDIA_PROJECTION)
    }

    AsyncFunction("stopSystemAudioCapture") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      val stopIntent = Intent(context, HausAudioCaptureService::class.java).apply {
        action = HausAudioCaptureService.ACTION_STOP
      }
      context.startService(stopIntent)
      context.stopService(Intent(context, HausAudioCaptureService::class.java))
      true
    }

    AsyncFunction("getOutputTimingSnapshot") {
      val context = appContext.reactContext ?: return@AsyncFunction mapOf(
        "platform" to "android",
        "sampleRate" to 48000,
        "outputLatencyMs" to null,
        "hasHardwareTimestamp" to false
      )
      val am = context.getSystemService(AudioManager::class.java)
      val sr = am?.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48000
      val framesPerBuf = am?.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull() ?: 256
      val ioBufferMs = (framesPerBuf.toDouble() / sr.coerceAtLeast(8000).toDouble()) * 1000.0

      var routeType = "built-in-speaker"
      var bluetoothProfile = "none"
      var routeName = "Device Speaker"
      if (am != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        val btA2dp = outputs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP }
        val btSco = outputs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
        val ble = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          outputs.firstOrNull {
            it.type == AudioDeviceInfo.TYPE_BLE_HEADSET || it.type == AudioDeviceInfo.TYPE_BLE_SPEAKER
          }
        } else null
        val usb = outputs.firstOrNull {
          it.type == AudioDeviceInfo.TYPE_USB_DEVICE || it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        }
        val hdmi = outputs.firstOrNull { it.type == AudioDeviceInfo.TYPE_HDMI }
        val active = ble ?: btA2dp ?: btSco ?: usb ?: hdmi ?: outputs.firstOrNull()
        if (active != null) {
          routeName = active.productName?.toString() ?: routeName
          when {
            ble != null && active == ble -> { routeType = "bluetooth-le"; bluetoothProfile = "le-audio" }
            btA2dp != null && active == btA2dp -> { routeType = "bluetooth-a2dp"; bluetoothProfile = "a2dp" }
            btSco != null && active == btSco -> { routeType = "bluetooth-hfp"; bluetoothProfile = "hfp" }
            usb != null && active == usb -> { routeType = "usb" }
            hdmi != null && active == hdmi -> { routeType = "hdmi" }
          }
        }
      }

      mapOf(
        "platform" to "android",
        "sampleRate" to sr,
        "outputLatencyMs" to (if (bluetoothProfile == "none") ioBufferMs * 2.0 else null),
        "ioBufferDurationMs" to ioBufferMs,
        "routePortType" to routeType,
        "routeName" to routeName,
        "bluetoothProfile" to bluetoothProfile,
        "hasHardwareTimestamp" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT),
        "includesBluetoothDelay" to false
      )
    }

    AsyncFunction("startCalibrationCapture") { sampleRate: Int? ->
      val context = appContext.reactContext ?: throw IllegalStateException("context_unavailable")
      val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
        PackageManager.PERMISSION_GRANTED
      if (!granted) throw SecurityException("microphone_permission_denied")
      calibrationRecorder.start(sampleRate ?: 48_000)
    }

    AsyncFunction("measureAmbientNoise") { durationMs: Int? ->
      calibrationRecorder.measureAmbientNoise(durationMs ?: 800)
    }

    AsyncFunction("measureChirpArrival") { options: Map<String, Any>? ->
      val windowMs = (options?.get("windowMs") as? Number)?.toInt() ?: 1200
      val chirpDurationMs = (options?.get("chirpDurationMs") as? Number)?.toInt() ?: 180
      val startHz = (options?.get("startHz") as? Number)?.toDouble() ?: 400.0
      val endHz = (options?.get("endHz") as? Number)?.toDouble() ?: 8000.0
      calibrationRecorder.measureChirpArrival(windowMs, chirpDurationMs, startHz, endHz)
    }

    AsyncFunction("stopCalibrationCapture") {
      calibrationRecorder.stop()
    }
  }

  private fun startServiceWithProjection(
    context: android.content.Context,
    resultCode: Int,
    data: Intent,
    options: Map<String, Any>,
  ) {
    val rate = (options["sampleRate"] as? Number)?.toInt() ?: 48_000
    val channels = (options["channels"] as? Number)?.toInt() ?: 2
    val hubUrl = options["hubUrl"] as? String
    val routeId = options["routeId"] as? String
    val authToken = options["authToken"] as? String

    val serviceIntent = Intent(context, HausAudioCaptureService::class.java).apply {
      action = HausAudioCaptureService.ACTION_START
      putExtra(HausAudioCaptureService.EXTRA_PROJECTION_CODE, resultCode)
      putExtra(HausAudioCaptureService.EXTRA_PROJECTION_DATA, data)
      putExtra(HausAudioCaptureService.EXTRA_SAMPLE_RATE, rate)
      putExtra(HausAudioCaptureService.EXTRA_CHANNELS, channels)
      if (!hubUrl.isNullOrBlank()) putExtra(HausAudioCaptureService.EXTRA_HUB_URL, hubUrl)
      if (!routeId.isNullOrBlank()) putExtra(HausAudioCaptureService.EXTRA_ROUTE_ID, routeId)
      if (!authToken.isNullOrBlank()) putExtra(HausAudioCaptureService.EXTRA_AUTH_TOKEN, authToken)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      context.startForegroundService(serviceIntent)
    } else {
      context.startService(serviceIntent)
    }
  }

  companion object {
    private const val REQUEST_CODE_MEDIA_PROJECTION = 4108
  }
}

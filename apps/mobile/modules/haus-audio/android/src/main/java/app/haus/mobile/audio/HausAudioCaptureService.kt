// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.audio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.annotation.RequiresApi
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean

class HausAudioCaptureService : Service() {
  private val running = AtomicBoolean(false)
  private var projection: MediaProjection? = null
  private var recorder: AudioRecord? = null
  private var captureThread: Thread? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopCapture()
      stopSelf()
      return START_NOT_STICKY
    }
    ensureForegroundNotification()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val resultCode = intent?.getIntExtra(EXTRA_PROJECTION_CODE, Int.MIN_VALUE) ?: Int.MIN_VALUE
      val projectionData = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent?.getParcelableExtra(EXTRA_PROJECTION_DATA, Intent::class.java)
      } else {
        @Suppress("DEPRECATION")
        intent?.getParcelableExtra(EXTRA_PROJECTION_DATA)
      }
      val hubUrl = intent?.getStringExtra(EXTRA_HUB_URL)?.trimEnd('/')
      val routeId = intent?.getStringExtra(EXTRA_ROUTE_ID)?.trim()
      val authToken = intent?.getStringExtra(EXTRA_AUTH_TOKEN)?.trim()
      if (resultCode != Int.MIN_VALUE && projectionData != null && !hubUrl.isNullOrEmpty() && !routeId.isNullOrEmpty()) {
        val sampleRate = intent?.getIntExtra(EXTRA_SAMPLE_RATE, 48_000) ?: 48_000
        val channels = (intent?.getIntExtra(EXTRA_CHANNELS, 2) ?: 2).coerceIn(1, 2)
        startPlaybackCapture(resultCode, projectionData, sampleRate, channels, hubUrl, routeId, authToken)
      }
    }
    return START_NOT_STICKY
  }

  private fun ensureForegroundNotification() {
    val channelId = "haus_audio_capture"
    val nm = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm?.getNotificationChannel(channelId) == null) {
      nm?.createNotificationChannel(
        NotificationChannel(channelId, "Haus System Audio", NotificationManager.IMPORTANCE_LOW)
      )
    }
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, channelId)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    val notification = builder
      .setContentTitle("Haus Audio Active")
      .setContentText("Streaming device audio to your selected rooms")
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  private fun startPlaybackCapture(
    resultCode: Int,
    data: Intent,
    sampleRate: Int,
    channels: Int,
    hubUrl: String,
    routeId: String,
    authToken: String?,
  ) {
    stopCapture()
    val mgr = getSystemService(MediaProjectionManager::class.java) ?: return
    val proj = mgr.getMediaProjection(resultCode, data) ?: return
    projection = proj
    proj.registerCallback(
      object : MediaProjection.Callback() {
        override fun onStop() {
          // Immediately cease capture and remove foreground service when OS revokes consent.
          stopCapture()
          stopSelf()
        }
      },
      Handler(Looper.getMainLooper())
    )

    val config = AudioPlaybackCaptureConfiguration.Builder(proj)
      .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
      .addMatchingUsage(AudioAttributes.USAGE_GAME)
      .build()

    val channelMask = if (channels == 1) AudioFormat.CHANNEL_IN_MONO else AudioFormat.CHANNEL_IN_STEREO
    val format = AudioFormat.Builder()
      .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
      .setSampleRate(sampleRate)
      .setChannelMask(channelMask)
      .build()

    val minBytes = AudioRecord.getMinBufferSize(sampleRate, channelMask, AudioFormat.ENCODING_PCM_FLOAT)
    val record = AudioRecord.Builder()
      .setAudioFormat(format)
      .setBufferSizeInBytes(maxOf(minBytes * 2, 16_384))
      .setAudioPlaybackCaptureConfig(config)
      .build()

    recorder = record
    running.set(true)
    record.startRecording()

    val endpoint = "$hubUrl/api/media/routes/$routeId/pcm"
    captureThread = Thread({
      // Batch 100ms chunks (~10 req/s instead of 50 req/s) over persistent HTTP keep-alive.
      val readChunkFrames = (sampleRate / 50).coerceAtLeast(256)
      val batchTargetFrames = (sampleRate / 10).coerceAtLeast(readChunkFrames)
      val pcm = FloatArray(readChunkFrames * channels)
      val batchPayload = ByteArray(batchTargetFrames * channels * 4)
      val leBuf = ByteBuffer.wrap(batchPayload).order(ByteOrder.LITTLE_ENDIAN)
      var accumulatedFrames = 0
      var batchStartPtsUs = 0L
      var ptsUs = 0L

      while (running.get() && !Thread.currentThread().isInterrupted) {
        val readSamples = record.read(pcm, 0, pcm.size, AudioRecord.READ_BLOCKING)
        if (readSamples <= 0) break

        val framesRead = readSamples / channels
        if (accumulatedFrames == 0) {
          batchStartPtsUs = ptsUs
          leBuf.clear()
        }
        val writableSamples = minOf(readSamples, (batchTargetFrames - accumulatedFrames) * channels)
        for (i in 0 until writableSamples) {
          leBuf.putFloat(pcm[i])
        }
        accumulatedFrames += writableSamples / channels
        ptsUs += (framesRead.toLong() * 1_000_000L) / sampleRate.toLong()

        if (accumulatedFrames >= batchTargetFrames) {
          val bytesToSend = accumulatedFrames * channels * 4
          val status = postPcmChunk(endpoint, authToken, batchPayload, bytesToSend, sampleRate, channels, batchStartPtsUs)
          accumulatedFrames = 0
          if (status == 401 || status == 403 || status == 404) {
            // Route stopped or token revoked: fail closed and tear down immediately.
            running.set(false)
            stopSelf()
            break
          }
        }
      }
      if (accumulatedFrames > 0 && running.get()) {
        val bytesToSend = accumulatedFrames * channels * 4
        postPcmChunk(endpoint, authToken, batchPayload, bytesToSend, sampleRate, channels, batchStartPtsUs)
      }
    }, "haus-android-playback-capture").apply { start() }
  }

  private fun isAllowedUploadEndpoint(url: URL): Boolean {
    // System audio PCM is sensitive data: require authenticated HTTPS everywhere except loopback tests.
    if (url.protocol.equals("https", ignoreCase = true)) return true
    if (!url.protocol.equals("http", ignoreCase = true)) return false
    val host = url.host?.lowercase() ?: return false
    return host == "localhost" || host == "127.0.0.1" || host == "::1"
  }

  private fun postPcmChunk(
    endpoint: String,
    authToken: String?,
    bytes: ByteArray,
    length: Int,
    sampleRate: Int,
    channels: Int,
    ptsUs: Long,
  ): Int {
    return try {
      val parsedUrl = URL(endpoint)
      if (!isAllowedUploadEndpoint(parsedUrl)) {
        // Fail closed: require HTTPS for non-LAN remote PCM ingestion.
        return 403
      }
      val conn = (parsedUrl.openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        doOutput = true
        connectTimeout = 2500
        readTimeout = 2500
        setFixedLengthStreamingMode(length)
        setRequestProperty("Connection", "keep-alive")
        setRequestProperty("Content-Type", "application/octet-stream")
        setRequestProperty("X-Haus-Sample-Rate", sampleRate.toString())
        setRequestProperty("X-Haus-Channels", channels.toString())
        setRequestProperty("X-Haus-Pts-Us", ptsUs.toString())
        if (!authToken.isNullOrEmpty()) {
          setRequestProperty("Authorization", "Bearer $authToken")
        }
      }
      conn.outputStream.use { out ->
        out.write(bytes, 0, length)
      }
      val code = conn.responseCode
      // Drain and close the response stream (without conn.disconnect()) so Android's
      // HttpURLConnection pool reuses the persistent keep-alive TCP socket across batches.
      val stream = if (code in 200..399) conn.inputStream else conn.errorStream
      stream?.use { it.readBytes() }
      code
    } catch (_: Exception) {
      -1
    }
  }

  private fun stopCapture() {
    running.set(false)
    captureThread?.interrupt()
    captureThread = null
    recorder?.runCatching {
      stop()
      release()
    }
    recorder = null
    projection?.runCatching { stop() }
    projection = null
  }

  override fun onDestroy() {
    stopCapture()
    super.onDestroy()
  }

  companion object {
    const val ACTION_START = "app.haus.mobile.audio.START_CAPTURE"
    const val ACTION_STOP = "app.haus.mobile.audio.STOP_CAPTURE"
    const val EXTRA_PROJECTION_CODE = "projection_code"
    const val EXTRA_PROJECTION_DATA = "projection_data"
    const val EXTRA_SAMPLE_RATE = "sample_rate"
    const val EXTRA_CHANNELS = "channels"
    const val EXTRA_HUB_URL = "hub_url"
    const val EXTRA_ROUTE_ID = "route_id"
    const val EXTRA_AUTH_TOKEN = "auth_token"
    private const val NOTIFICATION_ID = 4107
  }
}

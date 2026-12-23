/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import android.app.PendingIntent
import android.content.Intent
import android.graphics.drawable.Icon
import androidx.wear.watchface.complications.data.ComplicationData
import androidx.wear.watchface.complications.data.ComplicationType
import androidx.wear.watchface.complications.data.LongTextComplicationData
import androidx.wear.watchface.complications.data.MonochromaticImage
import androidx.wear.watchface.complications.data.PlainComplicationText
import androidx.wear.watchface.complications.data.ShortTextComplicationData
import androidx.wear.watchface.complications.data.TimeRange
import androidx.wear.watchface.complications.datasource.ComplicationRequest
import androidx.wear.watchface.complications.datasource.SuspendingComplicationDataSourceService
import java.time.Instant

/** A number from longer ago is shown as one that is not known. */
private const val GOOD_FOR_MS = 60 * 60_000L

/**
 * How many lights are on, or that there is an alert. A face is seen by everybody around, so it has
 * numbers and no names.
 */
class LightsComplication : SuspendingComplicationDataSourceService() {
  override fun getPreviewData(type: ComplicationType): ComplicationData? = data(type, "3", "3 lights on", null)

  override suspend fun onComplicationRequest(request: ComplicationRequest): ComplicationData? {
    val (glance, at) = Shelf(this).read() ?: return data(request.complicationType, "–", "Open Haus", null)
    val until = at + GOOD_FOR_MS
    if (until < System.currentTimeMillis()) return data(request.complicationType, "–", "Open Haus", null)
    val alerts = glance.alerts.size
    val lights = glance.lightsOn
    val words = when {
      alerts == 1 -> "1 alert"
      alerts > 1 -> "$alerts alerts"
      lights == 0 -> "Lights off"
      lights == 1 -> "1 light on"
      else -> "$lights lights on"
    }
    val number = if (alerts > 0) "$alerts!" else "$lights"
    return data(request.complicationType, number, words, until)
  }

  private fun data(type: ComplicationType, number: String, words: String, until: Long?): ComplicationData? {
    val said = PlainComplicationText.Builder(words).build()
    val icon = MonochromaticImage.Builder(Icon.createWithResource(this, R.drawable.light)).build()
    val time = until?.let { TimeRange.before(Instant.ofEpochMilli(it)) } ?: TimeRange.ALWAYS
    val open = PendingIntent.getActivity(
      this,
      0,
      Intent(this, MainActivity::class.java),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    return when (type) {
      ComplicationType.SHORT_TEXT ->
        ShortTextComplicationData.Builder(PlainComplicationText.Builder(number).build(), said)
          .setMonochromaticImage(icon)
          .setTapAction(open)
          .setValidTimeRange(time)
          .build()
      ComplicationType.LONG_TEXT ->
        LongTextComplicationData.Builder(said, said)
          .setMonochromaticImage(icon)
          .setTapAction(open)
          .setValidTimeRange(time)
          .build()
      else -> null
    }
  }
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import android.content.ComponentName
import android.content.Context
import androidx.wear.tiles.TileService
import androidx.wear.watchface.complications.datasource.ComplicationDataSourceUpdateRequester
import app.haus.wrist.WristGlance
import app.haus.wrist.WristJson
import java.io.File
import kotlinx.serialization.Serializable

@Serializable
private data class Kept(val glance: WristGlance, val at: Long)

/** What the watch remembers of the home. The tile and the complication are drawn from it. */
class Shelf(private val context: Context) {
  private val file = File(context.noBackupFilesDir, "glance.json")

  fun read(): Pair<WristGlance, Long>? = runCatching {
    WristJson.decodeFromString(Kept.serializer(), file.readText()).let { it.glance to it.at }
  }.getOrNull()

  /** Keeps the picture, or nothing of it, and has drawn again what shows a part of it. */
  @Synchronized
  fun keep(glance: WristGlance?, at: Long) {
    val before = read()?.first
    if (glance == null) {
      file.delete()
    } else {
      val next = File(file.parentFile, "${file.name}.new")
      next.writeText(WristJson.encodeToString(Kept.serializer(), Kept(glance, at)))
      next.renameTo(file)
    }
    if (before?.lightsOn != glance?.lightsOn || before?.alerts?.size != glance?.alerts?.size) {
      ComplicationDataSourceUpdateRequester
        .create(context, ComponentName(context, LightsComplication::class.java))
        .requestUpdateAll()
    }
    if (before?.quick() != glance?.quick()) {
      TileService.getUpdater(context).requestUpdate(HomeTile::class.java)
    }
  }
}

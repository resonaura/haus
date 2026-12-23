/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.mobile.surface

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.text.format.DateFormat
import android.view.View
import android.widget.RemoteViews
import java.util.Date
import org.json.JSONException
import org.json.JSONObject

/** Favorites and scenes on the home screen. It reads a picture that the app leaves for it. */
class HomeWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    manager.updateAppWidget(ids, draw(context))
  }

  companion object {
    private const val SHELF = "haus.surface"
    private const val NEWS = "news"
    /** A number from longer ago is shown as one that is not known. */
    private const val GOOD_FOR_MS = 60 * 60_000L
    private const val TILES = 4

    fun keep(context: Context, news: String) {
      val shelf = context.getSharedPreferences(SHELF, Context.MODE_PRIVATE).edit()
      if (news.isEmpty()) shelf.remove(NEWS) else shelf.putString(NEWS, news)
      shelf.apply()
      val manager = AppWidgetManager.getInstance(context) ?: return
      val widgets = ComponentName(context, HomeWidget::class.java)
      if (manager.getAppWidgetIds(widgets).isEmpty()) return
      manager.updateAppWidget(widgets, draw(context))
      if (news.isNotEmpty()) drawAgainWhenOld(context)
    }

    private fun drawAgainWhenOld(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      val ids = manager.getAppWidgetIds(ComponentName(context, HomeWidget::class.java))
      val again = Intent(context, HomeWidget::class.java)
        .setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
        .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      context.getSystemService(AlarmManager::class.java)?.set(
        AlarmManager.RTC,
        System.currentTimeMillis() + GOOD_FOR_MS,
        PendingIntent.getBroadcast(context, 0, again, flags),
      )
    }

    private fun read(context: Context): JSONObject? {
      val kept = context.getSharedPreferences(SHELF, Context.MODE_PRIVATE).getString(NEWS, null)
      return try {
        kept?.let(::JSONObject)?.takeIf { it.getInt("schema") == 1 }
      } catch (_: JSONException) {
        null
      }
    }

    private fun link(context: Context, link: String): PendingIntent =
      PendingIntent.getActivity(
        context, 0, HausSurfaceModule.open(context, link),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )

    private fun words(context: Context, news: JSONObject?): String {
      if (news == null) return context.getString(R.string.haus_open)
      val alerts = news.getInt("alerts")
      val lights = news.getInt("lightsOn")
      return when {
        alerts > 0 -> context.resources.getQuantityString(R.plurals.haus_alerts, alerts, alerts)
        lights > 0 -> context.resources.getQuantityString(R.plurals.haus_lights, lights, lights)
        else -> context.getString(R.string.haus_lights_off)
      }
    }

    private fun draw(context: Context): RemoteViews {
      val news = read(context)
      val at = news?.getLong("at") ?: 0
      val old = System.currentTimeMillis() - at >= GOOD_FOR_MS
      val views = RemoteViews(context.packageName, R.layout.haus_widget)
      views.setTextViewText(R.id.haus_name, news?.getString("name") ?: "Haus")
      views.setTextViewText(R.id.haus_words, words(context, news.takeUnless { old }))
      views.setOnClickPendingIntent(R.id.haus_widget, link(context, "haus://home"))
      views.setViewVisibility(R.id.haus_at, if (news == null) View.GONE else View.VISIBLE)
      val time = DateFormat.getTimeFormat(context).format(Date(at))
      views.setTextViewText(R.id.haus_at, context.getString(R.string.haus_as_of, time))
      views.removeAllViews(R.id.haus_tiles)
      val tiles = news?.getJSONArray("tiles") ?: return views
      for (index in 0 until minOf(TILES, tiles.length()))
        views.addView(R.id.haus_tiles, row(context, tiles.getJSONObject(index), old))
      return views
    }

    private fun row(context: Context, tile: JSONObject, old: Boolean): RemoteViews {
      val row = RemoteViews(context.packageName, R.layout.haus_tile)
      val text = tile.getString("text")
      row.setTextViewText(R.id.haus_tile_name, tile.getString("name"))
      row.setTextViewText(R.id.haus_tile_text, if (old) "" else text)
      row.setImageViewResource(R.id.haus_tile_icon, icon(tile.getString("icon")))
      val dim = old || !tile.getBoolean("live") || !tile.getBoolean("on")
      row.setInt(R.id.haus_tile_icon, "setImageAlpha", if (dim) 120 else 255)
      row.setOnClickPendingIntent(R.id.haus_tile, link(context, tile.getString("link")))
      return row
    }

    private fun icon(name: String): Int = when (name) {
      "light" -> R.drawable.haus_light
      "plug" -> R.drawable.haus_plug
      "climate" -> R.drawable.haus_climate
      "cover" -> R.drawable.haus_cover
      "lock" -> R.drawable.haus_lock
      "fan" -> R.drawable.haus_fan
      "media" -> R.drawable.haus_media
      "sensor" -> R.drawable.haus_sensor
      "scene" -> R.drawable.haus_scene
      else -> R.drawable.haus_other
    }
  }
}

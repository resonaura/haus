/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.mobile.surface

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject

class HausSurfaceModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("HausSurface")

    Function("show") { news: String -> HomeWidget.keep(context, news) }

    Function("shortcuts") { items: String ->
      val list = JSONArray(items)
      val shortcuts = (0 until list.length()).map { shortcut(list.getJSONObject(it)) }
      ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
      Unit
    }
  }

  private fun shortcut(item: JSONObject): ShortcutInfoCompat {
    val icon = if (item.getString("icon") == "scene") R.drawable.haus_scene else R.drawable.haus_other
    return ShortcutInfoCompat.Builder(context, item.getString("id"))
      .setShortLabel(item.getString("title"))
      .setIcon(IconCompat.createWithResource(context, icon))
      .setIntent(open(context, item.getString("link")))
      .build()
  }

  companion object {
    /** Only this app opens the link, also when another one says that it knows the scheme. */
    fun open(context: Context, link: String): Intent =
      Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName)
  }
}

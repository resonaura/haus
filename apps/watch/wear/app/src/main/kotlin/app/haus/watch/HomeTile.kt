/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
package app.haus.watch

import androidx.wear.protolayout.ActionBuilders
import androidx.wear.protolayout.ColorBuilders.argb
import androidx.wear.protolayout.DimensionBuilders.dp
import androidx.wear.protolayout.DimensionBuilders.expand
import androidx.wear.protolayout.DimensionBuilders.sp
import androidx.wear.protolayout.DimensionBuilders.weight
import androidx.wear.protolayout.LayoutElementBuilders.Box
import androidx.wear.protolayout.LayoutElementBuilders.Column
import androidx.wear.protolayout.LayoutElementBuilders.FontStyle
import androidx.wear.protolayout.LayoutElementBuilders.LayoutElement
import androidx.wear.protolayout.LayoutElementBuilders.Row
import androidx.wear.protolayout.LayoutElementBuilders.Spacer
import androidx.wear.protolayout.LayoutElementBuilders.Text
import androidx.wear.protolayout.ModifiersBuilders.Background
import androidx.wear.protolayout.ModifiersBuilders.Clickable
import androidx.wear.protolayout.ModifiersBuilders.Corner
import androidx.wear.protolayout.ModifiersBuilders.Modifiers
import androidx.wear.protolayout.ModifiersBuilders.Padding
import androidx.wear.protolayout.ModifiersBuilders.Semantics
import androidx.wear.protolayout.ResourceBuilders
import androidx.wear.protolayout.TimelineBuilders.Timeline
import androidx.wear.tiles.RequestBuilders
import androidx.wear.tiles.TileBuilders
import androidx.wear.tiles.TileService
import app.haus.wrist.WristAge
import app.haus.wrist.WristState
import app.haus.wrist.WristTile
import app.haus.wrist.view
import com.google.common.util.concurrent.ListenableFuture
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.guava.future
import kotlinx.coroutines.withTimeoutOrNull

private const val VERSION = "1"
private const val WHITE = 0xFFF4F4F4.toInt()
private const val GREY = 0xFFC9C9C9.toInt()
private const val QUIET = 0xFF242424.toInt()
private const val LIT = 0xFF4A4A4A.toInt()

/** The system waits ten seconds for a tile. It has to be shown long before that. */
private const val PATIENCE_MS = 6_000L

/**
 * Up to four things that a tap does, beside the watch face. Nothing that lets somebody in is among
 * them, because a tile is one swipe away from anybody who holds the wrist.
 */
class HomeTile : TileService() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

  override fun onTileRequest(request: RequestBuilders.TileRequest): ListenableFuture<TileBuilders.Tile> =
    scope.future {
      val model = WristModel.of(this@HomeTile)
      withTimeoutOrNull(PATIENCE_MS) {
        model.wake()
        val tile = pressed(request.currentState.lastClickableId, model.state.value)
        if (tile != null && model.order(tile)) {
          // Long enough for most lamps to say that they did it.
          delay(1_500)
          model.wake()
        }
      }
      model.look()
      TileBuilders.Tile.Builder()
        .setResourcesVersion(VERSION)
        .setTileTimeline(Timeline.fromLayoutElement(layout(model.state.value, model.now.value)))
        .build()
    }

  /**
   * What was tapped, if this is a tap. The system may say the same again when it only refreshes the
   * tile, and a second time would switch the lamp back. So each drawing of the tile has a stamp
   * that works once, and a tap for `on` does nothing for a lamp that is on by now.
   */
  private fun pressed(clicked: String, state: WristState): WristTile? {
    val (stamp, want, id) = clicked.split('|', limit = 3).takeIf { it.size == 3 } ?: return null
    val used = getSharedPreferences("tile", MODE_PRIVATE)
    if (used.getString("stamp", null) == stamp) return null
    used.edit().putString("stamp", stamp).commit()
    return state.glance?.quick()?.firstOrNull { it.id == id && it.press?.want?.name.orEmpty() == want }
  }

  override fun onTileResourcesRequest(
    request: RequestBuilders.ResourcesRequest,
  ): ListenableFuture<ResourceBuilders.Resources> =
    scope.future { ResourceBuilders.Resources.Builder().setVersion(VERSION).build() }

  override fun onDestroy() {
    scope.cancel()
    super.onDestroy()
  }

  private fun layout(state: WristState, now: Long): LayoutElement {
    val view = state.view(now)
    val quick = state.glance?.quick().orEmpty()
    val title = when {
      state.glance == null -> "Open Haus on your phone"
      quick.isEmpty() -> "Mark favorites in Haus"
      view.age == WristAge.Old -> view.ageWords ?: "Not live"
      else -> state.glance?.name.orEmpty()
    }
    val page = Column.Builder().setWidth(expand()).setHeight(expand())
      .addContent(text(title, 13f, GREY))
      .addContent(Spacer.Builder().setHeight(dp(6f)).build())
    for (pair in quick.chunked(2)) {
      val row = Row.Builder().setWidth(expand()).setHeight(weight(1f))
      pair.forEachIndexed { at, tile ->
        if (at > 0) row.addContent(Spacer.Builder().setWidth(dp(6f)).build())
        row.addContent(button(tile, "$now", view.tiles.firstOrNull { it.id == tile.id }?.on ?: tile.on))
      }
      page.addContent(row.build()).addContent(Spacer.Builder().setHeight(dp(6f)).build())
    }
    return Box.Builder().setWidth(expand()).setHeight(expand())
      .setModifiers(
        Modifiers.Builder()
          .setPadding(Padding.Builder().setStart(dp(14f)).setEnd(dp(14f)).setTop(dp(26f)).setBottom(dp(26f)).build())
          .setClickable(clickable("open", openApp()))
          .build(),
      )
      .addContent(page.build())
      .build()
  }

  private fun button(tile: WristTile, stamp: String, on: Boolean): LayoutElement =
    Box.Builder().setWidth(weight(1f)).setHeight(expand())
      .setModifiers(
        Modifiers.Builder()
          .setBackground(
            Background.Builder().setColor(argb(if (on) LIT else QUIET))
              .setCorner(Corner.Builder().setRadius(dp(18f)).build())
              .build(),
          )
          .setClickable(
            clickable(
              "$stamp|${tile.press?.want?.name.orEmpty()}|${tile.id}",
              ActionBuilders.LoadAction.Builder().build(),
            ),
          )
          .setSemantics(
            Semantics.Builder()
              .setContentDescription("${tile.press?.label} ${tile.name}. ${tile.text}")
              .build(),
          )
          .build(),
      )
      .addContent(
        Column.Builder()
          .addContent(text(tile.name, 13f, WHITE))
          .addContent(text(tile.text.ifEmpty { tile.press?.label.orEmpty() }, 11f, GREY))
          .build(),
      )
      .build()

  private fun text(value: String, size: Float, color: Int): LayoutElement =
    Text.Builder().setText(value).setMaxLines(2)
      .setFontStyle(FontStyle.Builder().setSize(sp(size)).setColor(argb(color)).build())
      .build()

  private fun clickable(id: String, action: ActionBuilders.Action): Clickable =
    Clickable.Builder().setId(id).setOnClick(action).build()

  private fun openApp(): ActionBuilders.Action =
    ActionBuilders.LaunchAction.Builder()
      .setAndroidActivity(
        ActionBuilders.AndroidActivity.Builder()
          .setPackageName(packageName)
          .setClassName(MainActivity::class.java.name)
          .build(),
      )
      .build()
}

// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.glass

import android.annotation.SuppressLint
import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import com.facebook.react.views.scroll.ReactHorizontalScrollView
import com.facebook.react.views.scroll.ReactScrollView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.roundToInt

/** Lies in a list and lets that list fade towards an end that has more behind it. */
@SuppressLint("ViewConstructor")
class HausFadeView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), ViewTreeObserver.OnPreDrawListener {
  var size = 0f
  var atStart = true
  var atEnd = true
  private val density = resources.displayMetrics.density
  private var list: Any? = null

  override fun onPreDraw(): Boolean {
    fade()
    return true
  }

  fun fade() {
    when (val list = list) {
      is ReactScrollView -> {
        val beyond = (list.getChildAt(0)?.height ?: 0) - list.height
        val (start, end) = ends(list.scrollY, beyond, list.height)
        if (start == list.fadingEdgeLengthStart && end == list.fadingEdgeLengthEnd) return
        list.fadingEdgeLengthStart = start
        list.fadingEdgeLengthEnd = end
        list.isVerticalFadingEdgeEnabled = start > 0 || end > 0
        separate(list, start > 0 || end > 0)
        list.setFadingEdgeLength(maxOf(start, end))
      }
      is ReactHorizontalScrollView -> {
        val beyond = (list.getChildAt(0)?.width ?: 0) - list.width
        val (left, right) = ends(list.scrollX, beyond, list.width)
        val turned = list.layoutDirection == LAYOUT_DIRECTION_RTL
        val (start, end) = if (turned) right to left else left to right
        if (start == list.fadingEdgeLengthStart && end == list.fadingEdgeLengthEnd) return
        list.fadingEdgeLengthStart = start
        list.fadingEdgeLengthEnd = end
        list.isHorizontalFadingEdgeEnabled = start > 0 || end > 0
        separate(list, start > 0 || end > 0)
        list.setFadingEdgeLength(maxOf(start, end))
      }
    }
  }

  /**
   * Fading inside the round corners of a parent leaves a dark line along them. A list with a layer
   * of its own fades first and is cut after that. Glass has to see the page, so its list has none.
   */
  private fun separate(list: ViewGroup, fades: Boolean) {
    val own = fades && !holdsGlass(list)
    list.setLayerType(if (own) View.LAYER_TYPE_HARDWARE else View.LAYER_TYPE_NONE, null)
  }

  private fun holdsGlass(view: View): Boolean =
    view is HausSheetView ||
      (view is ViewGroup && (0 until view.childCount).any { holdsGlass(view.getChildAt(it)) })

  /** As long as in `computeScrollShadowTargets` of KGX: they grow over the first pixels. */
  private fun ends(offset: Int, beyond: Int, shown: Int): Pair<Int, Int> {
    if (beyond <= density || size <= 0f) return 0 to 0
    val length = minOf(size * density, shown / 2f)
    val ramp = (size / 2).coerceIn(8f, 20f) * density
    val at = offset.coerceIn(0, beyond)
    val start = if (atStart) length * (at / ramp).coerceAtMost(1f) else 0f
    val end = if (atEnd) length * ((beyond - at) / ramp).coerceAtMost(1f) else 0f
    return start.roundToInt() to end.roundToInt()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    list = generateSequence(parent) { it.parent }
      .firstOrNull { it is ReactScrollView || it is ReactHorizontalScrollView }
    viewTreeObserver.addOnPreDrawListener(this)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(this)
    list = null
    super.onDetachedFromWindow()
  }
}

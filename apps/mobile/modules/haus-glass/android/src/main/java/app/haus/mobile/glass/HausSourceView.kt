// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.glass

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.RenderNode
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/** The pages on screen, the last one on top, and the glass that shows them. */
private val sources = mutableListOf<HausSourceView>()
private val sheets = mutableSetOf<HausSheetView>()

private val blurs = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

/** A page. It keeps its picture, so that glass beside it can draw the picture once more. */
@SuppressLint("ViewConstructor")
class HausSourceView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  @get:RequiresApi(Build.VERSION_CODES.S)
  internal val picture by lazy { RenderNode("haus-page") }

  override fun dispatchDraw(canvas: Canvas) {
    if (!blurs || !canvas.isHardwareAccelerated) return super.dispatchDraw(canvas)
    picture.setPosition(0, 0, width, height)
    val recording = picture.beginRecording()
    try {
      super.dispatchDraw(recording)
    } finally {
      picture.endRecording()
    }
    canvas.drawRenderNode(picture)
  }

  /** The system redraws only where the change is. Glass elsewhere shows the same change. */
  override fun onDescendantInvalidated(child: View, target: View) {
    super.onDescendantInvalidated(child, target)
    // Glass that redraws in the page is the answer to a change, not a change.
    if (target is HausSheetView) return
    sheets.forEach(View::invalidate)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    sources += this
    sheets.forEach(View::invalidate)
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    sources -= this
    sheets.forEach(View::invalidate)
  }
}

/** Something in front of a page, or above other things in it, that draws what is behind it. */
@SuppressLint("ViewConstructor")
abstract class HausSheetView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext), ViewTreeObserver.OnPreDrawListener {
  protected val density = resources.displayMetrics.density
  private val here = IntArray(2)
  private val there = IntArray(2)
  private val drawnAt = IntArray(2)

  init {
    setWillNotDraw(false)
  }

  @RequiresApi(Build.VERSION_CODES.S)
  protected abstract fun paint(canvas: Canvas)

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (!blurs || !canvas.isHardwareAccelerated || width == 0 || height == 0) return
    if (sources.isEmpty()) return
    getLocationOnScreen(drawnAt)
    paint(canvas)
  }

  /** Records what lies behind this view, with [margin] more on every side. */
  @RequiresApi(Build.VERSION_CODES.S)
  protected fun record(node: RenderNode, margin: Int) {
    getLocationOnScreen(here)
    node.setPosition(-margin, -margin, width + margin, height + margin)
    val canvas = node.beginRecording()
    try {
      val window = appContext.currentActivity?.window?.decorView?.background
      (window as? ColorDrawable)?.let { canvas.drawColor(it.color) }
      val path = upwards(this)
      val around = path.indexOfFirst { it is HausSourceView }
      val page = if (around >= 0) path[around] else sources.last()
      // The colour of the app lies on a view around the page.
      upwards(page).drop(1).asReversed().forEach { view ->
        view.background?.let { at(canvas, view, margin) { it.draw(canvas) } }
      }
      if (around >= 0) below(canvas, path.subList(0, around + 1).asReversed(), margin)
      else sources.last().let {
        at(canvas, it, margin) {
          if (it.picture.hasDisplayList()) canvas.drawRenderNode(it.picture)
        }
      }
    } finally {
      node.endRecording()
    }
  }

  /**
   * A page cannot be drawn into itself. Glass in a page draws what the page paints before it: the
   * views that lie lower beside each step of the [path] from the page down to the glass.
   */
  @RequiresApi(Build.VERSION_CODES.S)
  private fun below(canvas: Canvas, path: List<View>, margin: Int) {
    path.zipWithNext { group, next ->
      if (group !is ViewGroup) return@zipWithNext
      at(canvas, group, margin) {
        group.background?.draw(canvas)
        canvas.translate(-group.scrollX.toFloat(), -group.scrollY.toFloat())
        for (position in 0 until group.childCount) {
          val child = group.getChildAt(group.getChildDrawingOrder(position))
          if (child === next) break
          if (child.visibility == VISIBLE) drawChild(canvas, child, drawingTime)
        }
      }
    }
  }

  private fun upwards(from: View): List<View> =
    generateSequence<Any>(from) { (it as? View)?.parent }.filterIsInstance<View>().toList()

  private inline fun at(canvas: Canvas, view: View, margin: Int, draw: () -> Unit) {
    view.getLocationOnScreen(there)
    val saved = canvas.save()
    canvas.translate((margin + there[0] - here[0]).toFloat(), (margin + there[1] - here[1]).toFloat())
    draw()
    canvas.restoreToCount(saved)
  }

  override fun onPreDraw(): Boolean {
    getLocationOnScreen(here)
    if (!here.contentEquals(drawnAt)) invalidate()
    return true
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    sheets += this
    viewTreeObserver.addOnPreDrawListener(this)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(this)
    sheets -= this
    super.onDetachedFromWindow()
  }
}

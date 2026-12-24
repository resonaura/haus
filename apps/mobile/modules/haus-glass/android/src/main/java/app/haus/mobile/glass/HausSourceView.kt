// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.glass

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.RenderNode
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.view.View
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

/** Something in front of a page that draws what is behind it. */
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
  protected abstract fun paint(canvas: Canvas, page: HausSourceView)

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (!blurs || !canvas.isHardwareAccelerated || width == 0 || height == 0) return
    val page = page() ?: return
    getLocationOnScreen(drawnAt)
    paint(canvas, page)
  }

  /** Records the page as it lies behind this view, with [margin] more on every side. */
  @RequiresApi(Build.VERSION_CODES.S)
  protected fun record(node: RenderNode, page: HausSourceView, margin: Int) {
    getLocationOnScreen(here)
    page.getLocationOnScreen(there)
    node.setPosition(-margin, -margin, width + margin, height + margin)
    val recording = node.beginRecording()
    val window = appContext.currentActivity?.window?.decorView?.background
    (window as? ColorDrawable)?.let { recording.drawColor(it.color) }
    recording.translate(
      (margin + there[0] - here[0]).toFloat(), (margin + there[1] - here[1]).toFloat(),
    )
    if (page.picture.hasDisplayList()) recording.drawRenderNode(page.picture)
    node.endRecording()
  }

  /** A view cannot show a picture that it is part of. */
  private fun page() = sources.lastOrNull { page ->
    generateSequence(parent) { it.parent }.none { it === page }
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

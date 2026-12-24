// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.glass

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Glass, blur that grows, and lists that fade at their ends. Lengths are in density-independent pixels. */
class HausGlassModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HausGlass")
    Constant("blurs") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.S }

    View(HausSourceView::class) {}

    View(HausBackdropView::class) {
      Prop("sigma") { view: HausBackdropView, value: Float -> view.sigma = value }
      Prop("cornerRadius") { view: HausBackdropView, value: Float -> view.cornerRadius = value }
      Prop("bevel") { view: HausBackdropView, value: Float -> view.bevel = value }
      Prop("refraction") { view: HausBackdropView, value: Float -> view.refraction = value }
      Prop("dispersion") { view: HausBackdropView, value: Float -> view.dispersion = value }
      Prop("saturation") { view: HausBackdropView, value: Float -> view.saturation = value }
      OnViewDidUpdateProps { view: HausBackdropView -> view.invalidate() }
    }

    View(HausProgressiveView::class) {
      Prop("sigma") { view: HausProgressiveView, value: Float -> view.sigma = value }
      Prop("start") { view: HausProgressiveView, value: Float -> view.start = value }
      Prop("fromTop") { view: HausProgressiveView, value: Boolean -> view.fromTop = value }
      OnViewDidUpdateProps { view: HausProgressiveView -> view.invalidate() }
    }

    View(HausFadeView::class) {
      Prop("size") { view: HausFadeView, value: Float -> view.size = value }
      Prop("atStart") { view: HausFadeView, value: Boolean -> view.atStart = value }
      Prop("atEnd") { view: HausFadeView, value: Boolean -> view.atEnd = value }
      OnViewDidUpdateProps { view: HausFadeView -> view.fade() }
    }
  }
}

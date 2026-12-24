// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.glass

import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Bends the edge of what its child draws, as thick glass does. Android has no such material. */
class HausGlassModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HausGlass")
    Constant("bends") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU }

    View(HausLensView::class) {
      Prop("cornerRadius") { view: HausLensView, value: Float -> view.lens.cornerRadius = value }
      Prop("bevel") { view: HausLensView, value: Float -> view.lens.bevel = value }
      Prop("refraction") { view: HausLensView, value: Float -> view.lens.refraction = value }
      Prop("dispersion") { view: HausLensView, value: Float -> view.lens.dispersion = value }
      Prop("saturation") { view: HausLensView, value: Float -> view.lens.saturation = value }
      OnViewDidUpdateProps { view: HausLensView -> view.bend() }
    }
  }
}

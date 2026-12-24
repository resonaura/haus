/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import ExpoModulesCore

/// Blur that grows, and lists that fade at their ends. The system has neither to offer.
public final class HausGlassModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HausGlass")
    Constant("blurs") { true }

    View(HausProgressiveView.self) {
      Prop("sigma") { (view: HausProgressiveView, value: Double) in view.sigma = value }
      Prop("start") { (view: HausProgressiveView, value: Double) in view.start = value }
      Prop("fromTop") { (view: HausProgressiveView, value: Bool) in view.fromTop = value }
      Prop("dark") { (view: HausProgressiveView, value: Bool) in view.dark = value }
      OnViewDidUpdateProps { (view: HausProgressiveView) in view.build() }
    }

    View(HausFadeView.self) {
      Prop("size") { (view: HausFadeView, value: Double) in view.size = value }
      Prop("atStart") { (view: HausFadeView, value: Bool) in view.atStart = value }
      Prop("atEnd") { (view: HausFadeView, value: Bool) in view.atEnd = value }
      OnViewDidUpdateProps { (view: HausFadeView) in view.fade() }
    }
  }
}

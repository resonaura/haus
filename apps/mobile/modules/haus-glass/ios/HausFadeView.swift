/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import ExpoModulesCore

/// Lies in a list and lets that list fade towards an end that has more behind it.
public final class HausFadeView: ExpoView {
  var size = 0.0
  var atStart = true
  var atEnd = true

  private weak var list: UIScrollView?
  private var watches: [NSKeyValueObservation] = []
  private let gradient = CAGradientLayer()

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    watches = []
    if list?.layer.mask === gradient { list?.layer.mask = nil }
    list = nil
    guard window != nil else { return }
    var above = superview
    while let view = above, !(view is UIScrollView) { above = view.superview }
    guard let found = above as? UIScrollView else { return }
    list = found
    watches = [
      found.observe(\.contentOffset) { [weak self] _, _ in self?.fade() },
      found.observe(\.contentSize) { [weak self] _, _ in self?.fade() },
      found.observe(\.bounds) { [weak self] _, _ in self?.fade() },
    ]
    fade()
  }

  func fade() {
    guard let list else { return }
    let bounds = list.bounds
    let sideways = list.contentSize.width > bounds.width + 1
    let shown = sideways ? bounds.width : bounds.height
    let beyond = (sideways ? list.contentSize.width : list.contentSize.height) - shown
    guard shown > 0, beyond > 1, size > 0 else { return clear() }
    // As long as in `computeScrollShadowTargets` of KGX: they grow over the first pixels.
    let length = min(size, shown / 2)
    let ramp = min(20, max(8, size / 2))
    let offset = min(beyond, max(0, sideways ? list.contentOffset.x : list.contentOffset.y))
    let start = atStart ? length * min(1, offset / ramp) : 0
    let end = atEnd ? length * min(1, (beyond - offset) / ramp) : 0
    guard start > 0 || end > 0 else { return clear() }

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let (hidden, visible) = (UIColor.clear.cgColor, UIColor.black.cgColor)
    gradient.colors = [start > 0 ? hidden : visible, visible, visible, end > 0 ? hidden : visible]
    gradient.locations = [0, NSNumber(value: start / shown), NSNumber(value: 1 - end / shown), 1]
    gradient.startPoint = .zero
    gradient.endPoint = sideways ? CGPoint(x: 1, y: 0) : CGPoint(x: 0, y: 1)
    gradient.frame = bounds
    if list.layer.mask !== gradient { list.layer.mask = gradient }
    CATransaction.commit()
  }

  private func clear() {
    if list?.layer.mask === gradient { list?.layer.mask = nil }
  }
}

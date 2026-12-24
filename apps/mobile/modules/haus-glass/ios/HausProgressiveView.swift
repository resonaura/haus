/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import ExpoModulesCore

private final class GradientView: UIView {
  override class var layerClass: AnyClass { CAGradientLayer.self }
  var gradient: CAGradientLayer? { layer as? CAGradientLayer }
}

/// The system has a few fixed blurs. An animation towards one that stands still gives any less of it.
private final class SoftView: UIVisualEffectView {
  private var animator: UIViewPropertyAnimator?

  func soften(_ style: UIBlurEffect.Style, amount: Double) {
    animator?.stopAnimation(true)
    effect = nil
    let animator = UIViewPropertyAnimator(duration: 1, curve: .linear) { [weak self] in
      self?.effect = UIBlurEffect(style: style)
    }
    animator.pausesOnCompletion = true
    animator.fractionComplete = max(0.01, min(1, amount))
    self.animator = animator
    clear()
  }

  /// A material adds a colour over its blur, a grey one on a black page. The blur is its first view.
  private func clear() {
    for colour in subviews.dropFirst() { colour.isHidden = true }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    clear()
  }

  deinit { animator?.stopAnimation(true) }
}

/// A blur that grows from nothing to `sigma` at one edge. Each step blurs what the one before left,
/// and fades in, so there is no line where any of them begins.
public final class HausProgressiveView: ExpoView {
  var sigma = 0.0
  var start = 0.0
  var fromTop = true
  var dark = false

  /// The widest blur of the material, in points.
  private static let widest = 30.0
  private let steps = (0..<4).map { _ in SoftView(effect: nil) }
  private var observer: NSObjectProtocol?

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    isUserInteractionEnabled = false
    for step in steps {
      step.mask = GradientView()
      addSubview(step)
    }
    // An app that comes back finds such an animation finished, and the blur complete.
    observer = NotificationCenter.default.addObserver(
      forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.build() }
  }

  deinit { observer.map(NotificationCenter.default.removeObserver) }

  func build() {
    #if os(tvOS)
      let style: UIBlurEffect.Style = dark ? .dark : .light
    #else
      let style: UIBlurEffect.Style = dark ? .systemUltraThinMaterialDark : .systemUltraThinMaterialLight
    #endif
    for (index, step) in steps.enumerated() {
      let full = pow(2, Double(index + 1 - steps.count))
      let before = index == 0 ? 0 : full / 2
      // Blurs over each other add up as the root of their squares.
      let own = sigma * (full * full - before * before).squareRoot()
      step.soften(style, amount: own / Self.widest)
      guard let gradient = (step.mask as? GradientView)?.gradient else { continue }
      let from = start + (1 - start) * before
      let to = start + (1 - start) * full
      gradient.colors = [UIColor.clear.cgColor, UIColor.black.cgColor]
      gradient.startPoint = CGPoint(x: 0.5, y: fromTop ? 1 - from : from)
      gradient.endPoint = CGPoint(x: 0.5, y: fromTop ? 1 - to : to)
    }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    for step in steps {
      step.frame = bounds
      step.mask?.frame = bounds
    }
  }
}

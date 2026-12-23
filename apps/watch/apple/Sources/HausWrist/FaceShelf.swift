/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import Foundation

/// All that a watch face learns of the home. A face is seen by everybody around, so it has numbers
/// and no names, and nothing that lets anybody in.
public struct FaceNews: Codable, Equatable, Sendable {
  public var lightsOn: Int
  public var alerts: Int
  /// When the app heard it, in milliseconds.
  public var at: Double

  public init(lightsOn: Int, alerts: Int, at: Double) {
    self.lightsOn = lightsOn
    self.alerts = alerts
    self.at = at
  }

  /// A number from longer ago is shown as one that is not known.
  public static let goodForMs: Double = 60 * 60_000
}

/// Between the app and its complication. They are two programs in one group.
public enum FaceShelf {
  private static let shelf = UserDefaults(suiteName: "group.app.haus.mobile.watch")

  public static func read() -> FaceNews? {
    shelf?.data(forKey: "news").flatMap { try? JSONDecoder().decode(FaceNews.self, from: $0) }
  }

  /// Says whether the face has to be drawn again. The system allows that a few times in an hour,
  /// so a number that is the same is written but not drawn.
  public static func write(_ news: FaceNews?) -> Bool {
    let before = read()
    if let news, let data = try? JSONEncoder().encode(news) {
      shelf?.set(data, forKey: "news")
    } else {
      shelf?.removeObject(forKey: "news")
    }
    guard let before, let news else { return before != news }
    return before.lightsOn != news.lightsOn || before.alerts != news.alerts
      || news.at - before.at > FaceNews.goodForMs / 2
  }
}

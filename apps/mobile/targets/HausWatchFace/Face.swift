/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import HausWrist
import SwiftUI
import WidgetKit

struct FaceEntry: TimelineEntry {
  let date: Date
  let news: FaceNews?
}

struct FaceProvider: TimelineProvider {
  func placeholder(in context: Context) -> FaceEntry { FaceEntry(date: .now, news: nil) }

  func getSnapshot(in context: Context, completion: @escaping (FaceEntry) -> Void) {
    completion(FaceEntry(date: .now, news: FaceShelf.read()))
  }

  /// What is known now, and that it is not known any more when it is too old. The app asks for a new
  /// timeline when something changed.
  func getTimeline(in context: Context, completion: @escaping (Timeline<FaceEntry>) -> Void) {
    let news = FaceShelf.read()
    let end = news.map { Date(timeIntervalSince1970: ($0.at + FaceNews.goodForMs) / 1000) }
    guard let news, let end, end > .now else {
      return completion(Timeline(entries: [FaceEntry(date: .now, news: nil)], policy: .never))
    }
    completion(
      Timeline(
        entries: [FaceEntry(date: .now, news: news), FaceEntry(date: end, news: nil)], policy: .never))
  }
}

struct FaceView: View {
  @Environment(\.widgetFamily) private var family
  let entry: FaceEntry

  private var symbol: String {
    guard let news = entry.news else { return "house" }
    return news.alerts > 0 ? "exclamationmark.triangle.fill" : news.lightsOn > 0 ? "lightbulb.fill" : "lightbulb"
  }

  private var words: String {
    guard let news = entry.news else { return "Open Haus" }
    if news.alerts > 0 { return news.alerts == 1 ? "1 alert" : "\(news.alerts) alerts" }
    if news.lightsOn == 0 { return "Lights off" }
    return news.lightsOn == 1 ? "1 light on" : "\(news.lightsOn) lights on"
  }

  var body: some View {
    Group {
      switch family {
      case .accessoryInline:
        Label(words, systemImage: symbol)
      case .accessoryRectangular:
        HStack {
          Image(systemName: symbol).font(.title3)
          VStack(alignment: .leading) {
            Text("Haus").font(.headline)
            Text(words).font(.caption)
          }
          Spacer(minLength: 0)
        }
      default:
        VStack(spacing: 0) {
          Image(systemName: symbol)
          Text(entry.news.map { "\($0.alerts > 0 ? $0.alerts : $0.lightsOn)" } ?? "–")
            .font(.system(.body, design: .rounded).monospacedDigit())
        }
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Haus, \(words)")
    .containerBackground(.clear, for: .widget)
  }
}

@main
struct HausFace: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "app.haus.home", provider: FaceProvider()) { FaceView(entry: $0) }
      .configurationDisplayName("Home")
      .description("Lights that are on, and alerts.")
      .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryInline, .accessoryRectangular])
  }
}

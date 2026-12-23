/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import SwiftUI
import WidgetKit

struct HomeEntry: TimelineEntry {
  let date: Date
  let news: SurfaceNews?
  var old: Bool { news.map { $0.end <= date } ?? true }

  /// The two numbers, or that they are not known any more. It names nothing of the home.
  var words: String {
    guard let news, !old else { return "Open Haus" }
    if news.alerts > 0 { return news.alerts == 1 ? "1 alert" : "\(news.alerts) alerts" }
    if news.lightsOn == 0 { return "Lights off" }
    return news.lightsOn == 1 ? "1 light on" : "\(news.lightsOn) lights on"
  }

  var symbol: String {
    guard let news, !old else { return "house" }
    return news.alerts > 0
      ? "exclamationmark.triangle.fill" : news.lightsOn > 0 ? "lightbulb.fill" : "lightbulb"
  }
}

struct HomeProvider: TimelineProvider {
  func placeholder(in context: Context) -> HomeEntry { HomeEntry(date: .now, news: nil) }

  func getSnapshot(in context: Context, completion: @escaping (HomeEntry) -> Void) {
    completion(HomeEntry(date: .now, news: SurfaceNews.read()))
  }

  /// The app asks for a new timeline when something changed. By itself a widget only grows old.
  func getTimeline(in context: Context, completion: @escaping (Timeline<HomeEntry>) -> Void) {
    let news = SurfaceNews.read()
    var entries = [HomeEntry(date: .now, news: news)]
    if let news, news.end > .now { entries.append(HomeEntry(date: news.end, news: news)) }
    completion(Timeline(entries: entries, policy: .never))
  }
}

private struct TileRow: View {
  let tile: SurfaceTile

  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: tile.symbol).frame(width: 20)
        .foregroundStyle(tile.on ? Color.orange : Color.secondary)
      VStack(alignment: .leading, spacing: 0) {
        Text(tile.name).font(.caption).fontWeight(.medium).lineLimit(1)
        if !tile.text.isEmpty {
          Text(tile.text).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        }
      }
      Spacer(minLength: 0)
    }
    .opacity(tile.live ? 1 : 0.5)
    .accessibilityElement(children: .combine)
  }
}

struct HomeView: View {
  @Environment(\.widgetFamily) private var family
  let entry: HomeEntry

  private var shown: Int { family == .systemLarge ? 8 : family == .systemMedium ? 4 : 0 }

  private var home: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Label(entry.news?.name ?? "Haus", systemImage: entry.symbol).font(.headline).lineLimit(1)
        Spacer(minLength: 0)
      }
      Text(entry.words).font(.subheadline)
      if let news = entry.news, shown > 0 {
        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
          ForEach(news.tiles.prefix(shown)) { tile in
            if let url = URL(string: tile.link) { Link(destination: url) { TileRow(tile: tile) } }
          }
        }
        .opacity(entry.old ? 0.5 : 1)
      }
      Spacer(minLength: 0)
      if let news = entry.news {
        Text("As of \(news.heard, format: .dateTime.hour().minute())")
          .font(.caption2).foregroundStyle(.secondary)
      }
    }
  }

  var body: some View {
    Group {
      switch family {
      case .accessoryInline:
        Label(entry.words, systemImage: entry.symbol)
      case .accessoryCircular:
        VStack(spacing: 0) {
          Image(systemName: entry.symbol)
          if let news = entry.news, !entry.old {
            Text("\(news.alerts > 0 ? news.alerts : news.lightsOn)").monospacedDigit()
          }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Haus, \(entry.words)")
      case .accessoryRectangular:
        VStack(alignment: .leading) {
          Label("Haus", systemImage: entry.symbol).font(.headline)
          Text(entry.words)
        }
      default:
        home
      }
    }
    .containerBackground(.background, for: .widget)
  }
}

@main
struct HausWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "app.haus.home", provider: HomeProvider()) { HomeView(entry: $0) }
      .configurationDisplayName("Home")
      .description("Your favorites, lights that are on, and alerts.")
      .supportedFamilies([
        .systemSmall, .systemMedium, .systemLarge,
        .accessoryCircular, .accessoryInline, .accessoryRectangular,
      ])
  }
}

// swift-tools-version: 5.9
// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
import PackageDescription

// Only Foundation, so `swift test` runs it on any Mac or Linux against apps/watch/vectors.
let package = Package(
  name: "HausWrist",
  platforms: [.watchOS(.v10), .macOS(.v13)],
  products: [.library(name: "HausWrist", targets: ["HausWrist"])],
  targets: [
    .target(name: "HausWrist"),
    .testTarget(name: "HausWristTests", dependencies: ["HausWrist"]),
  ]
)

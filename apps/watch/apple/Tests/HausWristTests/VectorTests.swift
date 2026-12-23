/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import XCTest
@testable import HausWrist

private struct Vectors: Decodable {
  struct Scenario: Decodable {
    let name: String
    let events: [Event]
    let look: Double
    let state: WristState
    let ask: [String]
    let view: WristView
  }
  struct Turn: Decodable {
    let dial: WristDial
    let clicks: Int
    let value: Double
  }
  let schema: Int
  let scenarios: [Scenario]
  let dials: [Turn]
}

private struct Event: Decodable {
  let type: String
  let at: Double
  let route: WristRoute?
  let glance: WristGlance?
  let id: String?
  let tile: String?
  let value: Double?
  let asked: Bool?
  let receipt: WristReceipt?

  func event() throws -> WristEvent {
    switch type {
    case "route": return .route(try XCTUnwrap(route), at: at)
    case "glance": return .glance(try XCTUnwrap(glance), at: at)
    case "gone": return .gone(at: at)
    case "receipt": return .receipt(try XCTUnwrap(receipt), at: at)
    case "tick": return .tick(at: at)
    case "order":
      return .order(
        id: try XCTUnwrap(id), tile: try XCTUnwrap(tile), value: value, asked: asked ?? false, at: at)
    // A new event has to be taught to Face.swift, so this is a failure and no skipped test.
    default: throw NSError(domain: "unknown event \(type)", code: 1)
    }
  }
}

/// The watch does what `packages/core/src/wrist` does.
final class VectorTests: XCTestCase {
  private func vectors() throws -> Vectors {
    let file = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().appendingPathComponent("vectors/wrist.json")
    return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file))
  }

  func testEveryScenarioEndsAsInTheReference() throws {
    let all = try vectors()
    XCTAssertEqual(all.schema, wristSchema)
    XCTAssertFalse(all.scenarios.isEmpty)
    for scenario in all.scenarios {
      var state = WristState()
      for event in scenario.events { state.happen(try event.event()) }
      XCTAssertEqual(state, scenario.state, scenario.name)
      XCTAssertEqual(state.unanswered, scenario.ask, scenario.name)
      XCTAssertEqual(state.view(at: scenario.look), scenario.view, scenario.name)
    }
  }

  func testTheCrownStopsWhereTheReferenceStops() throws {
    for turn in try vectors().dials {
      XCTAssertEqual(turn.dial.turned(turn.clicks), turn.value, accuracy: 0.000_1)
    }
  }

  func testAMessageOfANewerPhoneIsStillRead() throws {
    let receipt = #"{"id":"a","phase":"refused","reason":"moon_phase","extra":1}"#
    XCTAssertEqual(
      try JSONDecoder().decode(WristReceipt.self, from: Data(receipt.utf8)),
      WristReceipt(id: "a", phase: .refused, reason: .failed))
  }

  func testAQuestionIsWrittenAsThePhoneReadsIt() throws {
    let body = try JSONEncoder().encode(WristRequest.about("tap-1"))
    let read = try JSONDecoder().decode([String: String].self, from: body)
    XCTAssertEqual(read, ["ask": "about", "id": "tap-1"])
  }
}

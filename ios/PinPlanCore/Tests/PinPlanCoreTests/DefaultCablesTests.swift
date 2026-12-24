import XCTest
@testable import PinPlanCore

final class DefaultCablesTests: XCTestCase {
    private func type(_ wire: String, _ wires: [String]? = nil) -> DeviceType {
        var t = DeviceType(id: "tv", name: "TV location", category: .video, symbol: "TV", abbrev: "TV", shape: .square, color: "#0891b2",
                           unit: .each, unitPrice: 0, laborPrice: 0, defaultWire: wire, defaultMount: .wall, kind: .device,
                           billduProductId: nil, sort: 0, archived: nil, updatedAt: "2026-01-01T00:00:00Z")
        t.defaultWires = wires
        return t
    }

    func testListOrSingleOrOldCombined() {
        XCTAssertEqual(type("Cat6", ["Cat6", "Cat6", "Cat6"]).defaultCables, ["Cat6", "Cat6", "Cat6"])
        XCTAssertEqual(type("Cat6").defaultCables, ["Cat6"])
        XCTAssertEqual(type("HDMI + Cat6").defaultCables, ["HDMI", "Cat6"])
        XCTAssertEqual(type("None").defaultCables, [])
    }

    func testSetKeepsFirstAsDefaultWire() {
        var t = type("HDMI + Cat6")
        t.setDefaultCables(["Cat6", "Cat6", "Cat6"])
        XCTAssertEqual(t.defaultWire, "Cat6")
        XCTAssertEqual(t.defaultWires, ["Cat6", "Cat6", "Cat6"])
        t.setDefaultCables(["Coax"])
        XCTAssertEqual(t.defaultWire, "Coax")
        XCTAssertNil(t.defaultWires)
    }
}

import XCTest
@testable import PinPlanCore

final class LoopsTests: XCTestCase {
    private func bundle() -> (ProjectBundle, [DeviceType]) {
        var b = ProjectBundle(project: Project(id: "p", clientName: "C", address: "A"))
        b.sheets = [Sheet(id: "s1", projectId: "p", name: "1st", pageNumber: 1, order: 0, imageId: "i1", width: 1000, height: 800, pxPerFt: 10),
                    Sheet(id: "s2", projectId: "p", name: "2nd", pageNumber: 2, order: 1, imageId: "i2", width: 1000, height: 800, pxPerFt: 10)]
        return (b, Catalog.seed())
    }

    func testLoopedSpotLosesCableAndHomeRunThenGetsItBack() {
        var (b, cat) = bundle()
        let led = cat.first { $0.id == "led-spot-ceiling" }!
        let c = b.addCloset(kind: .equipment, sheetId: "s1", x: 0.9, y: 0.9)
        let a = b.addMarker(type: led, sheetId: "s1", x: 0.1, y: 0.1)
        let s = b.addMarker(type: led, sheetId: "s1", x: 0.3, y: 0.1)
        for id in [a.id, s.id] { b.updateMarker(id, pricing: Catalog.defaultPricing) { $0.closetId = c.id } }
        XCTAssertEqual(b.autoHomeRuns(catalog: cat, pricing: Catalog.defaultPricing), 2)
        b.setLoopFrom(s.id, from: a.id, type: led, pricing: Catalog.defaultPricing)
        let looped = b.liveMarkers.first { $0.id == s.id }!
        XCTAssertEqual(looped.loopFrom, a.id)
        XCTAssertEqual(looped.cables, [])
        XCTAssertEqual(b.liveRuns.count, 1, "the looped spot's home run goes")
        XCTAssertEqual(b.liveMarkers.flatMap(\.cables), led.defaultCables, "one cable for the zone")
        let lines = Loops.lines(b.liveMarkers, sheetId: "s1")
        XCTAssertEqual(lines.count, 1)
        XCTAssertEqual(lines[0].from.x, 0.1); XCTAssertEqual(lines[0].to.x, 0.3)
        XCTAssertTrue(Loops.lines(b.liveMarkers, sheetId: "s2").isEmpty)
        b.setLoopFrom(s.id, from: nil, type: led, pricing: Catalog.defaultPricing)
        XCTAssertEqual(b.liveMarkers.first { $0.id == s.id }!.cables, led.defaultCables)
    }

    func testNoCirclesAndOnlySameFloor() {
        var (b, cat) = bundle()
        let led = cat.first { $0.id == "led-spot-ceiling" }!
        let a = b.addMarker(type: led, sheetId: "s1", x: 0.1, y: 0.1)
        let m = b.addMarker(type: led, sheetId: "s1", x: 0.2, y: 0.1)
        let z = b.addMarker(type: led, sheetId: "s2", x: 0.2, y: 0.1)
        b.setLoopFrom(m.id, from: a.id, type: led, pricing: Catalog.defaultPricing)
        XCTAssertTrue(Loops.wouldCircle(b.liveMarkers, id: a.id, from: m.id))
        XCTAssertEqual(Loops.choices(for: b.liveMarkers.first { $0.id == a.id }!, in: b.liveMarkers).map(\.id), [])
        XCTAssertFalse(Loops.choices(for: b.liveMarkers.first { $0.id == m.id }!, in: b.liveMarkers).contains { $0.id == z.id })
    }

    func testDeletingASpotKeepsTheLoopTogether() {
        var (b, cat) = bundle()
        let led = cat.first { $0.id == "led-spot-ceiling" }!
        let a = b.addMarker(type: led, sheetId: "s1", x: 0.1, y: 0.1)
        let m = b.addMarker(type: led, sheetId: "s1", x: 0.2, y: 0.1)
        let n = b.addMarker(type: led, sheetId: "s1", x: 0.3, y: 0.1)
        b.setLoopFrom(m.id, from: a.id, type: led, pricing: Catalog.defaultPricing)
        b.setLoopFrom(n.id, from: m.id, type: led, pricing: Catalog.defaultPricing)
        b.deleteMarker(m.id)
        XCTAssertEqual(b.liveMarkers.first { $0.id == n.id }!.loopFrom, a.id)
        b.deleteMarker(a.id)
        let last = b.liveMarkers.first { $0.id == n.id }!
        XCTAssertNil(last.loopFrom)
        XCTAssertEqual(last.cables, led.defaultCables, "the last spot takes the zone's cable")
    }
}
